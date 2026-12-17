import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import type { S3Event } from 'aws-lambda';
import { generateText, Output } from 'ai';
import { getDocument, saveDocument } from './documents';
import { invoiceSchema } from './invoice';

const s3 = new S3Client({});
// Signs requests with the function's IAM role, so there is no API key to manage.
const bedrock = createAmazonBedrock({ credentialProvider: fromNodeProviderChain() });

const extractInvoice = async (file: Uint8Array, mediaType: string) => {
  const { output } = await generateText({
    model: bedrock(process.env.AI_MODEL!),
    output: Output.object({ schema: invoiceSchema }),
    messages: [
      {
        role: 'user',
        content: [
          { type: 'file', data: file, mediaType },
          { type: 'text', text: 'Read this invoice. Use null for anything it does not say. Do not guess.' }
        ]
      }
    ],
    maxOutputTokens: 8000
  });
  return output;
};

/** Runs once for every uploaded file. */
export const handler = async (event: S3Event) => {
  for (const record of event.Records) {
    const id = decodeURIComponent(record.s3.object.key.replaceAll('+', ' '));
    const document = await getDocument(id);
    if (!document) {
      console.warn(`Ignoring ${id}: it was not created through the API.`);
      continue;
    }
    const { createdAt, contentType } = document;
    try {
      const object = await s3.send(new GetObjectCommand({ Bucket: record.s3.bucket.name, Key: id }));
      const invoice = await extractInvoice(await object.Body!.transformToByteArray(), contentType);
      await saveDocument({ id, createdAt, contentType, status: 'done', invoice });
    } catch (error) {
      console.error(`Could not read document ${id}`, error);
      await saveDocument({ id, createdAt, contentType, status: 'failed', error: 'The document could not be read.' });
      // Lambda runs a failed upload event twice more, which covers a model that is briefly overloaded.
      throw error;
    }
  }
};
