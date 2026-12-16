import { randomUUID } from 'node:crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { getDocument, saveDocument } from './documents';

const s3 = new S3Client({});
const CONTENT_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];

const json = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body)
});

const readJson = (event: APIGatewayProxyEventV2): Record<string, unknown> => {
  try {
    const text = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body;
    return JSON.parse(text ?? '{}') ?? {};
  } catch {
    return {};
  }
};

export const handler = async (event: APIGatewayProxyEventV2) => {
  const { method } = event.requestContext.http;

  // Create a document and return a link the caller uploads the file to. The file goes straight to S3.
  if (method === 'POST' && event.rawPath === '/documents') {
    const { contentType } = readJson(event);
    if (typeof contentType !== 'string' || !CONTENT_TYPES.includes(contentType)) {
      return json(400, { error: `"contentType" must be one of: ${CONTENT_TYPES.join(', ')}.` });
    }
    const id = randomUUID();
    await saveDocument({ id, createdAt: new Date().toISOString(), contentType, status: 'waiting' });
    const uploadUrl = await getSignedUrl(
      s3,
      new PutObjectCommand({ Bucket: process.env.STP_UPLOADS_NAME!, Key: id, ContentType: contentType }),
      { expiresIn: 900 }
    );
    return json(201, { id, uploadUrl });
  }

  const id = event.rawPath.match(/^\/documents\/([^/]+)$/)?.[1];
  if (method === 'GET' && id) {
    const document = await getDocument(id);
    return document ? json(200, document) : json(404, { error: 'No such document.' });
  }

  return json(404, { error: 'Not found' });
};
