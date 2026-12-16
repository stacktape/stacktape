import postgres from 'postgres';

// Runs after every deploy, so every statement must be safe to repeat.
const sql = postgres(process.env.STP_DATABASE_CONNECTION_STRING, { ssl: 'prefer', onnotice: () => {} });

await sql`CREATE EXTENSION IF NOT EXISTS vector`;
await sql`
  CREATE TABLE IF NOT EXISTS chunks (
    document_id text NOT NULL,
    position integer NOT NULL,
    content text NOT NULL,
    embedding vector(1024) NOT NULL,
    PRIMARY KEY (document_id, position)
  )`;
await sql`CREATE INDEX IF NOT EXISTS chunks_embedding ON chunks USING hnsw (embedding vector_cosine_ops)`;
await sql.end();

console.info('The database is ready.');
