import { db } from './db';
import { EmbeddingError, embedQuery } from './embedding';

type RetrieveChunksInput = {
    userId: string;
    query: string;
    topK: number;
    rewriteQuery?: (query: string) => Promise<string>;
};

export type RetrievedChunk = {
    chunkId: string;
    documentId: string;
    sourceFilename: string;
    chunkNumber: number;
    text: string;
    pages: number[] | null;
};

/** Search indexed uploads. Callers must supply the user ID from authenticated context. */
export async function getBestKChunks({
    userId,
    query,
    topK,
    rewriteQuery,
}: RetrieveChunksInput): Promise<RetrievedChunk[]> {
    if (!Number.isSafeInteger(topK) || topK < 0) {
        throw new RangeError('topK must be a non-negative safe integer.');
    }

    const text = query.trim();
    if (!text || topK === 0) {
        return [];
    }

    const indexedChunk = await db('documents as d')
        .join('chunks as c', 'c.document_id', 'd.id')
        .where('d.user_id', userId)
        .first('c.id');
    if (!indexedChunk) {
        return [];
    }

    const searchQuery = rewriteQuery ? (await rewriteQuery(text)).trim() || text : text;
    const embedding = await embedQuery(searchQuery);
    const queryNorm = Math.hypot(...embedding);
    if (queryNorm === 0) {
        throw new EmbeddingError('Query embedding cannot be a zero vector.');
    }
    const normalizedQuery = embedding.map((value) => value / queryNorm);

    const { rows } = await db.raw<{ rows: RetrievedChunk[] }>(
        `SELECT
            c.id AS "chunkId",
            c.document_id AS "documentId",
            d.filename AS "sourceFilename",
            c.chunk_number AS "chunkNumber",
            c.content AS text,
            c.pages
        FROM documents AS d
        JOIN chunks AS c ON c.document_id = d.id
        CROSS JOIN LATERAL (
            SELECT sum(chunk_value * query_value)
                / nullif(sqrt(sum(chunk_value * chunk_value)), 0) AS similarity
            FROM unnest(c.embedding, ?::double precision[]) AS components(chunk_value, query_value)
        ) AS score
        WHERE d.user_id = ? AND score.similarity IS NOT NULL
        ORDER BY score.similarity DESC, d.id, c.chunk_number
        LIMIT ?`,
        [normalizedQuery, userId, topK],
    );

    return rows;
}
