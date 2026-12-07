import dotenv from 'dotenv';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { chunkMarkdown } from '../src/server/chunking';
import { EMBEDDING_BATCH_SIZE, embedDocuments } from '../src/server/embedding';

dotenv.config({ override: false, quiet: true });

const usage = `Usage:
  npm run chunking:debug -- document.md
  npm run chunking:debug -- --body-size 500 document.md

The Markdown must contain page markers such as --- Page 1 --- on their own lines.
Prints an ordered JSON array of chunks with chunkNumber, content, pages and embedding.
The body limit defaults to 2,000 characters; headings do not count toward it.
Uses the embedding service configured in .env (OLLAMA_BASE_URL). Does not write to PostgreSQL.`;

async function main() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            'body-size': { type: 'string', default: '2000' },
            'help': { type: 'boolean', short: 'h' },
        },
    });
    if (values.help) {
        console.log(usage);
        return;
    }
    if (positionals.length !== 1) {
        throw new Error(`Provide exactly one Markdown file.\n${usage}`);
    }

    const markdown = await readFile(positionals[0], 'utf8');
    const chunks = await chunkMarkdown(markdown, Number(values['body-size']));
    const embeddings: number[][] = [];
    for (let start = 0; start < chunks.length; start += EMBEDDING_BATCH_SIZE) {
        const batch = chunks.slice(start, start + EMBEDDING_BATCH_SIZE);
        console.error(`Embedding chunks ${start + 1}-${start + batch.length} of ${chunks.length}...`);
        embeddings.push(...(await embedDocuments(batch.map((chunk) => chunk.content))));
    }
    console.log(
        JSON.stringify(
            chunks.map((chunk, index) => ({ chunkNumber: index + 1, ...chunk, embedding: embeddings[index] })),
            null,
            2,
        ),
    );
}

void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Chunking failed.');
    process.exitCode = 1;
});
