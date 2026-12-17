import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { embedMany } from 'ai';
import { splitIntoChunks } from './chunks';
import { sql, toVector } from './database';
import { json, readJson } from './http';
import { embeddingModel } from './models';

/** `POST /documents` stores a document. Sending the same `id` again replaces it. */
export const handler = async (event: APIGatewayProxyEventV2) => {
  const { id, text } = readJson(event);
  if (typeof id !== 'string' || !id || typeof text !== 'string' || !text.trim()) {
    return json(400, { error: 'Send JSON with an "id" and a "text".' });
  }

  const chunks = splitIntoChunks(text);
  const { embeddings } = await embedMany({ model: embeddingModel, values: chunks, maxParallelCalls: 10 });

  await sql.begin(async (transaction) => {
    await transaction`DELETE FROM chunks WHERE document_id = ${id}`;
    for (const [position, content] of chunks.entries()) {
      await transaction`
        INSERT INTO chunks (document_id, position, content, embedding)
        VALUES (${id}, ${position}, ${content}, ${toVector(embeddings[position]!)}::vector)`;
    }
  });

  return json(201, { id, chunks: chunks.length });
};
