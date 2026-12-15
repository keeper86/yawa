import type { Chunks } from '@/types/db_schemas';
import { randomUUID } from 'crypto';
import { chunkMarkdown } from '../chunking';
import { db } from '../db';
import { domainError } from '../domainError';
import { embedDocuments } from '../embedding';

type IndexDocumentInput = {
    userId: string;
    documentId: string;
    markdown: string;
    bodySize?: number;
    pageCount?: number;
};

/** Chunk and embed an owned document, then atomically replace its stored index. */
export const indexDocument = async ({
    userId,
    documentId,
    markdown,
    bodySize,
    pageCount,
}: IndexDocumentInput): Promise<Chunks[]> => {
    const chunks = await chunkMarkdown(markdown, bodySize);
    const documentRef = { id: documentId, user_id: userId };
    const ownedDocument = await db('documents').select('id').where(documentRef).first();
    if (!ownedDocument) {
        throw domainError('NOT_FOUND', 'documentNotFound', 'Document not found');
    }

    const embeddings = chunks.length ? await embedDocuments(chunks.map((chunk) => chunk.content)) : [];

    return db.transaction(async (trx) => {
        const document = await trx('documents').select('id').where(documentRef).forUpdate().first();

        if (!document) {
            throw domainError('NOT_FOUND', 'documentNotFound', 'Document not found');
        }

        await trx('documents')
            .where(documentRef)
            .update({
                status: chunks.length ? 'ready' : 'empty',
                page_count: pageCount,
            });
        await trx('chunks').where({ document_id: documentId }).delete();

        if (chunks.length > 0) {
            await trx('chunks').insert(
                chunks.map((chunk, index) => ({
                    id: randomUUID(),
                    document_id: documentId,
                    chunk_number: index + 1,
                    content: chunk.content,
                    pages: chunk.pages,
                    embedding: embeddings[index],
                })),
            );
        }

        return trx('chunks').where({ document_id: documentId }).orderBy('chunk_number');
    });
};
