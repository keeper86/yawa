exports.up = async function (knex) {
    await knex.raw(`
        CREATE TABLE chunks (
            id           UUID    PRIMARY KEY DEFAULT gen_random_uuid(),
            document_id  UUID    NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            chunk_number INTEGER NOT NULL CHECK (chunk_number > 0),
            content      TEXT    NOT NULL,
            pages        INTEGER[] NOT NULL CHECK (cardinality(pages) > 0),
            embedding    DOUBLE PRECISION[] NOT NULL CHECK (array_ndims(embedding) = 1 AND cardinality(embedding) = 768),
            CONSTRAINT chunks_document_number_unique UNIQUE (document_id, chunk_number)
        )
    `);
};

exports.down = async function (knex) {
    await knex.schema.dropTableIfExists('chunks');
};
