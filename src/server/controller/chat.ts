import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import z from 'zod';
import { locales } from '@/i18n/config';
import { HISTORY_LIMIT, QUESTION_LIMIT } from '@/lib/chat';
import { promptLLM } from '../promptLLM';
import { getBestKChunks, type RetrievedChunk } from '../retriever';
import { getUserIdFromContext, protectedProcedure } from '../trpcRoot';

const prompts = z
    .object({ search: z.string(), answer: z.string(), generalAnswer: z.string() })
    .parse(parse(readFileSync(join(process.cwd(), 'src/server/prompts.yaml'), 'utf8')));
const answerLimit = 4000;
const question = z.string().trim().min(1).max(QUESTION_LIMIT);
const inputSchema = z.object({
    query: question,
    history: z.array(z.object({ query: question, answer: z.string().min(1).max(answerLimit) })).max(HISTORY_LIMIT),
    locale: z.enum(locales).default('en'),
});

export const send = () =>
    protectedProcedure.input(inputSchema).mutation(async ({ ctx, input }) => {
        const { query, history } = input;
        const userId = getUserIdFromContext(ctx);
        const conversation = { history, query };
        const ranked = await getBestKChunks({
            userId,
            query,
            topK: 5,
            rewriteQuery: history.length
                ? async () =>
                      (await promptLLM(prompts.search + JSON.stringify(conversation))).trim().slice(0, QUESTION_LIMIT)
                : undefined,
        });
        const chunks: RetrievedChunk[] = [];
        let remaining = 10000;
        for (const chunk of ranked) {
            const text = chunk.text.slice(0, remaining);
            chunks.push({ ...chunk, text });
            remaining -= text.length;
            if (!remaining) {
                break;
            }
        }
        const excerpts = chunks.map(({ sourceFilename, pages, text }) => ({ sourceFilename, pages, text }));
        const answerPrompt = excerpts.length ? prompts.answer : prompts.generalAnswer;
        const answer = await promptLLM(answerPrompt + JSON.stringify({ ...conversation, excerpts }));
        return { answer: z.string().trim().min(1).parse(answer).slice(0, answerLimit), chunks };
    });
