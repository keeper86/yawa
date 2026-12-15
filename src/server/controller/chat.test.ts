import { getCaller, getUnauthenticatedCaller, testUsers } from 'tests/vitest/setupTestcontainer';
import { after } from 'next/server';
import { vi, it, expect } from 'vitest';
import { pdfToMarkdownPages } from '../pdf2md';
import { promptLLM } from '../promptLLM';
import { embedQuery } from '../embedding';
import { HISTORY_LIMIT, QUESTION_LIMIT } from '@/lib/chat';

vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('../pdf2md', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../pdf2md')>()),
    pdfToMarkdownPages: vi.fn(),
}));
vi.mock('../promptLLM', () => ({ promptLLM: vi.fn() }));
vi.mock('../embedding', () => {
    const vector = Array(768).fill(1);
    return { embedDocuments: vi.fn().mockResolvedValue([vector]), embedQuery: vi.fn().mockResolvedValue(vector) };
});

async function finishIndexing() {
    const task = vi.mocked(after).mock.lastCall?.[0];
    if (typeof task !== 'function') {
        throw new Error('Expected an indexing callback');
    }
    await task();
}

it('requires a personal session and validates question and history limits', async () => {
    const input = { query: 'When?', history: [] };
    await expect(getUnauthenticatedCaller().chat.send(input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(getCaller().chat.send({ ...input, query: 'a'.repeat(QUESTION_LIMIT + 1) })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
    });
    await expect(
        getCaller().chat.send({ ...input, history: Array(HISTORY_LIMIT + 1).fill({ query: 'a', answer: 'b' }) }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
});

it('retries a failed upload and grounds follow-ups in the exact owned excerpts', async () => {
    const caller = getCaller();
    const other = getCaller(testUsers.otherUser.user_id);
    const input = {
        filename: 'library.pdf',
        mimeType: 'application/pdf',
        content: Buffer.from('%PDF-1.4').toString('base64'),
    };
    vi.mocked(pdfToMarkdownPages)
        .mockRejectedValueOnce(new Error('Conversion failed'))
        .mockResolvedValueOnce([
            { pageNumber: 1, markdown: '' },
            { pageNumber: 2, markdown: 'Open on Tuesday.' },
        ]);
    const { id } = await caller.uploadDocument(input);
    await finishIndexing();
    expect((await caller.listDocuments()).documents[0].status).toBe('failed');
    await expect(other.retryIndexing({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await caller.retryIndexing({ id });
    await finishIndexing();
    expect((await caller.listDocuments()).documents[0]).toMatchObject({ status: 'ready', pageCount: 2 });
    await caller.uploadDocument(input);
    expect(after).toHaveBeenCalledTimes(2);
    const generalConversation = {
        query: 'How does it work?',
        history: [{ query: 'What is photosynthesis?', answer: 'It is how plants use light to make sugars.' }],
    };
    vi.mocked(promptLLM).mockResolvedValueOnce('Plants use light, water, and carbon dioxide to make sugars.');
    await expect(other.chat.send(generalConversation)).resolves.toEqual({
        answer: 'Plants use light, water, and carbon dioxide to make sugars.',
        chunks: [],
    });
    expect(promptLLM).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('No PDF excerpts are available.'));
    const generalPrompt = vi.mocked(promptLLM).mock.lastCall?.[0] ?? '';
    expect(JSON.parse(generalPrompt.slice(generalPrompt.lastIndexOf('\n') + 1))).toEqual({
        ...generalConversation,
        excerpts: [],
    });
    expect(embedQuery).not.toHaveBeenCalled();
    vi.mocked(promptLLM).mockResolvedValueOnce('When is the library open?').mockResolvedValueOnce('Tuesday.');
    const history = [{ query: 'Which building?', answer: 'The library.' }];
    const result = await caller.chat.send({ query: 'When is it open?', history });
    expect(embedQuery).toHaveBeenLastCalledWith('When is the library open?');
    expect(result.chunks).toMatchObject([
        { documentId: id, sourceFilename: 'library.pdf', pages: [2], text: 'Open on Tuesday.' },
    ]);
    const prompt = vi.mocked(promptLLM).mock.lastCall?.[0];
    expect(prompt).toContain(JSON.stringify(history));
    expect(prompt).toContain('When is it open?');
    expect(prompt).toContain(result.chunks[0].text);
});
