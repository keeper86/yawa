import { randomUUID } from 'crypto';
import { getDb, testUsers } from 'tests/vitest/setupTestcontainer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMBEDDING_DIMENSION, embedDocuments } from '../embedding';

vi.mock('../embedding', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../embedding')>()),
    embedDocuments: vi.fn(),
}));

const embeddingFor = (text: string) =>
    Array.from({ length: EMBEDDING_DIMENSION }, (_, index) => (text.length + index) / EMBEDDING_DIMENSION);

beforeEach(() => {
    vi.mocked(embedDocuments)
        .mockReset()
        .mockImplementation(async (texts) => texts.map(embeddingFor));
});

let indexDocument: typeof import('./documentChunks').indexDocument;
const documentIds: string[] = [];
const userId = testUsers.testUser.user_id;

beforeAll(async () => {
    ({ indexDocument } = await import('./documentChunks'));
});

afterEach(async () => {
    await getDb()('documents').whereIn('id', documentIds).delete();
    documentIds.length = 0;
});

const createDocument = async (owner = userId, hash = randomUUID()) => {
    const id = randomUUID();
    await getDb()('documents').insert({
        id,
        user_id: owner,
        filename: 'fixture.pdf',
        content_sha256: hash,
        byte_size: 5,
        content: Buffer.from('%PDF-'),
    });
    documentIds.push(id);
    return id;
};

const replace = (documentId: string, markdown = '--- Page 1 ---\nOriginal body.') =>
    indexDocument({ userId, documentId, markdown });

const storedChunks = (documentId: string) =>
    getDb()('chunks').where({ document_id: documentId }).orderBy('chunk_number');

describe('document indexing (integration)', () => {
    it('enforces foreign keys, positive chunk numbers and nonempty pages', async () => {
        const documentId = await createDocument();
        const chunk = {
            document_id: documentId,
            chunk_number: 1,
            content: 'Body',
            pages: [1],
            embedding: embeddingFor('Body'),
        };

        await expect(getDb()('chunks').insert({ ...chunk, document_id: randomUUID() })).rejects.toMatchObject({
            code: '23503',
        });
        await expect(getDb()('chunks').insert({ ...chunk, chunk_number: 0 })).rejects.toMatchObject({
            code: '23514',
        });
        await expect(getDb()('chunks').insert({ ...chunk, pages: [] })).rejects.toMatchObject({
            code: '23514',
        });
        await expect(getDb()('chunks').insert({ ...chunk, embedding: [1, 2] })).rejects.toMatchObject({
            code: '23514',
        });
        await expect(getDb()('chunks').insert({ ...chunk, embedding: getDb().raw('NULL') })).rejects.toMatchObject({
            code: '23502',
        });
    });

    it('enforces unique chunk numbers per document and cascades document deletion', async () => {
        const documentId = await createDocument();
        const otherDocumentId = await createDocument();
        const chunk = {
            document_id: documentId,
            chunk_number: 1,
            content: 'Body',
            pages: [1],
            embedding: embeddingFor('Body'),
        };
        await getDb()('chunks').insert(chunk);
        await expect(getDb()('chunks').insert(chunk)).rejects.toMatchObject({ code: '23505' });
        await getDb()('chunks').insert({ ...chunk, document_id: otherDocumentId });

        await getDb()('documents').where({ id: documentId }).delete();

        expect(await storedChunks(documentId)).toEqual([]);
        expect(await storedChunks(otherDocumentId)).toHaveLength(1);
    });

    it('returns generated IDs, document references, pages and consecutive numbers in document order', async () => {
        const documentId = await createDocument();
        const chunks = await replace(
            documentId,
            '--- Page 12 ---\n# First\nFirst body.\n--- Page 14 ---\n## Second\nSecond body.',
        );

        expect(chunks).toEqual([
            {
                id: expect.any(String),
                document_id: documentId,
                chunk_number: 1,
                content: '# First\n\nFirst body.',
                pages: [12],
                embedding: embeddingFor('# First\n\nFirst body.'),
            },
            {
                id: expect.any(String),
                document_id: documentId,
                chunk_number: 2,
                content: '# First\n## Second\n\nSecond body.',
                pages: [14],
                embedding: embeddingFor('# First\n## Second\n\nSecond body.'),
            },
        ]);
        for (const chunk of chunks) {
            expect(chunk.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        }
        expect(new Set(chunks.map((chunk) => chunk.id)).size).toBe(chunks.length);
        expect(await storedChunks(documentId)).toEqual(chunks);
        expect(embedDocuments).toHaveBeenCalledWith(chunks.map((chunk) => chunk.content));
    });

    it('replaces existing chunks with fresh IDs and leaves other documents untouched', async () => {
        const hash = randomUUID();
        const documentId = await createDocument(userId, hash);
        const otherDocumentId = await createDocument(testUsers.otherUser.user_id, hash);
        const original = await replace(documentId);
        const otherChunks = await indexDocument({
            userId: testUsers.otherUser.user_id,
            documentId: otherDocumentId,
            markdown: '--- Page 2 ---\nOther document.',
        });

        const replacement = await replace(documentId, '--- Page 5 ---\nReplacement body.');

        expect(replacement).toHaveLength(1);
        expect(replacement[0]).toMatchObject({ chunk_number: 1, content: 'Replacement body.', pages: [5] });
        expect(replacement[0].id).not.toBe(original[0].id);
        expect(await storedChunks(documentId)).toEqual(replacement);
        expect(await storedChunks(otherDocumentId)).toEqual(otherChunks);
    });

    it('restores previous chunks when insertion fails after deletion', async () => {
        const documentId = await createDocument();
        const original = await replace(documentId);
        await getDb().raw("ALTER TABLE chunks ADD CONSTRAINT test_reject_chunk CHECK (content <> 'reject-me')");

        try {
            await expect(replace(documentId, '--- Page 1 ---\nreject-me')).rejects.toMatchObject({ code: '23514' });
            expect(await storedChunks(documentId)).toEqual(original);
        } finally {
            await getDb().raw('ALTER TABLE chunks DROP CONSTRAINT test_reject_chunk');
        }
    });

    it('leaves stored chunks intact when Markdown validation fails', async () => {
        const documentId = await createDocument();
        const original = await replace(documentId);
        vi.mocked(embedDocuments).mockClear();

        await expect(replace(documentId, 'Missing page markers.')).rejects.toThrow();
        await expect(replace(documentId, 'Unexpected prefix\n--- Page 1 ---\nBody.')).rejects.toThrow();

        expect(await storedChunks(documentId)).toEqual(original);
        expect(embedDocuments).not.toHaveBeenCalled();
    });

    it('preserves the previous index when embedding fails', async () => {
        const documentId = await createDocument();
        const original = await replace(documentId);
        vi.mocked(embedDocuments).mockRejectedValueOnce(new Error('Embedding unavailable'));

        await expect(replace(documentId, '--- Page 2 ---\nNew body.')).rejects.toThrow('Embedding unavailable');

        expect(await storedChunks(documentId)).toEqual(original);
    });

    it('embeds before acquiring the document lock or replacing stored chunks', async () => {
        const documentId = await createDocument();
        const original = await replace(documentId);
        vi.mocked(embedDocuments).mockImplementationOnce(async (texts) => {
            expect(await storedChunks(documentId)).toEqual(original);
            await getDb().transaction(async (trx) => {
                await trx('documents').where({ id: documentId }).forUpdate().noWait().first();
            });
            return texts.map(embeddingFor);
        });

        const chunks = await replace(documentId, '--- Page 2 ---\nNew body.');

        expect(chunks[0].embedding).toEqual(embeddingFor('New body.'));
        expect(await storedChunks(documentId)).toEqual(chunks);
    });

    it('rechecks ownership after embedding if the document was deleted', async () => {
        const documentId = await createDocument();
        vi.mocked(embedDocuments).mockImplementationOnce(async (texts) => {
            await getDb()('documents').where({ id: documentId }).delete();
            return texts.map(embeddingFor);
        });

        await expect(replace(documentId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        expect(await storedChunks(documentId)).toEqual([]);
    });

    it('rejects other users and missing documents without changing chunks', async () => {
        const documentId = await createDocument();
        const original = await replace(documentId);
        vi.mocked(embedDocuments).mockClear();

        await expect(
            indexDocument({
                userId: testUsers.otherUser.user_id,
                documentId,
                markdown: '--- Page 1 ---\nUnauthorized replacement.',
            }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(replace(randomUUID())).rejects.toMatchObject({ code: 'NOT_FOUND' });

        expect(await storedChunks(documentId)).toEqual(original);
        expect(embedDocuments).not.toHaveBeenCalled();
    });

    it('honors the optional body limit and can replace a document with an empty set', async () => {
        const documentId = await createDocument();
        const chunks = await indexDocument({
            userId,
            documentId,
            markdown: '--- Page 1 ---\nabcdefghij',
            bodySize: 5,
        });
        expect(chunks.map((chunk) => chunk.content)).toEqual(['abcde', 'fghij']);

        vi.mocked(embedDocuments).mockClear();
        expect(await replace(documentId, '--- Page 1 ---\n')).toEqual([]);
        expect(await storedChunks(documentId)).toEqual([]);
        expect(embedDocuments).not.toHaveBeenCalled();
    });

    it('serializes concurrent replacements into complete sets without mixed chunks', async () => {
        const documentId = await createDocument();
        await replace(documentId);
        const firstMarkdown = '--- Page 1 ---\n# A\nFirst A.\n# B\nFirst B.\n# C\nFirst C.';
        const secondMarkdown = '--- Page 2 ---\n# D\nSecond D.\n# E\nSecond E.';

        const [first, second] = await Promise.all([
            replace(documentId, firstMarkdown),
            replace(documentId, secondMarkdown),
        ]);

        expect(first.map((chunk) => chunk.content)).toEqual(['# A\n\nFirst A.', '# B\n\nFirst B.', '# C\n\nFirst C.']);
        expect(second.map((chunk) => chunk.content)).toEqual(['# D\n\nSecond D.', '# E\n\nSecond E.']);
        const stored = await storedChunks(documentId);
        expect([first, second]).toContainEqual(stored);
    });
});
