import type { APIGatewayProxyEventV2 } from 'aws-lambda';

export const json = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body)
});

export const readJson = (event: APIGatewayProxyEventV2): Record<string, unknown> => {
  try {
    const text = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body;
    return JSON.parse(text ?? '{}') ?? {};
  } catch {
    return {};
  }
};
