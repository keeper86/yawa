import { getCaller, getDb, testUsers } from 'tests/vitest/setupTestcontainer';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/server', () => ({ after: vi.fn() }));
import { EMBEDDING_DIMENSION, embedQuery } from './embedding';

vi.mock('./embedding', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./embedding')>()),
    embedQuery: vi.fn(),
}));

let getBestKChunks: typeof import('./retriever').getBestKChunks;
const userId = testUsers.testUser.user_id;
const otherUserId = testUsers.otherUser.user_id;
const documentIds: string[] = [];

const embedding = (x: number, y: number) => [x, y, ...Array<number>(EMBEDDING_DIMENSION - 2).fill(0)];

async function uploadPdf(ownerId: string, filename: string) {
    const { id } = await getCaller(ownerId).uploadDocument({
        filename,
        mimeType: 'application/pdf',
        content: Buffer.from(`%PDF-1.4\n${randomUUID()}\n%%EOF`).toString('base64'),
    });
    documentIds.push(id);
    return id;
}

beforeAll(async () => {
    ({ getBestKChunks } = await import('./retriever'));
});

beforeEach(() => {
    vi.mocked(embedQuery).mockReset().mockResolvedValue(embedding(1, 0));
});

afterEach(async () => {
    if (documentIds.length > 0) {
        await getDb()('documents').whereIn('id', documentIds.splice(0)).delete();
    }
});

describe('getBestKChunks', () => {
    it('ranks the user’s uploaded chunks by cosine similarity and returns their source metadata', async () => {
        const documentId = await uploadPdf(userId, 'lecture.pdf');
        const otherDocumentId = await uploadPdf(otherUserId, 'private.pdf');
        const bestChunkId = randomUUID();
        const nextChunkId = randomUUID();

        await getDb()('chunks').insert([
            {
                document_id: documentId,
                chunk_number: 1,
                content: 'Larger dot product, lower cosine similarity',
                pages: [1],
                embedding: embedding(100, 110),
            },
            {
                id: nextChunkId,
                document_id: documentId,
                chunk_number: 2,
                content: 'Second closest',
                pages: [2],
                embedding: embedding(1, 1),
            },
            {
                id: bestChunkId,
                document_id: documentId,
                chunk_number: 3,
                content: 'Closest owned chunk',
                pages: [3, 4],
                embedding: embedding(3, 1),
            },
            {
                document_id: otherDocumentId,
                chunk_number: 1,
                content: 'Other user’s exact match',
                pages: [1],
                embedding: embedding(1, 0),
            },
        ]);

        await expect(getBestKChunks({ userId, query: 'example question', topK: 2 })).resolves.toEqual([
            {
                chunkId: bestChunkId,
                documentId,
                sourceFilename: 'lecture.pdf',
                chunkNumber: 3,
                text: 'Closest owned chunk',
                pages: [3, 4],
            },
            {
                chunkId: nextChunkId,
                documentId,
                sourceFilename: 'lecture.pdf',
                chunkNumber: 2,
                text: 'Second closest',
                pages: [2],
            },
        ]);
        expect(embedQuery).toHaveBeenCalledExactlyOnceWith('example question');
    });

    it('returns an empty list when the user has only unindexed uploads', async () => {
        await uploadPdf(userId, 'pending.pdf');

        await expect(getBestKChunks({ userId, query: 'example question', topK: 3 })).resolves.toEqual([]);
        expect(embedQuery).not.toHaveBeenCalled();
    });

    it('skips embedding when there is no query or when zero results are requested', async () => {
        await expect(getBestKChunks({ userId, query: '   ', topK: 3 })).resolves.toEqual([]);
        await expect(getBestKChunks({ userId, query: 'example question', topK: 0 })).resolves.toEqual([]);
        expect(embedQuery).not.toHaveBeenCalled();
    });
});
