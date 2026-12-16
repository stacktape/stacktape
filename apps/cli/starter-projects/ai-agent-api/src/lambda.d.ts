/** Globals that the Node.js Lambda runtime provides for streamed responses. */
declare namespace awslambda {
  type UrlEvent = {
    rawPath: string;
    body?: string;
    isBase64Encoded: boolean;
    requestContext: { http: { method: string } };
  };
  type ResponseStream = import('node:stream').Writable;

  function streamifyResponse(
    handler: (event: UrlEvent, responseStream: ResponseStream) => Promise<void>
  ): (event: UrlEvent, responseStream: ResponseStream) => Promise<void>;

  namespace HttpResponseStream {
    function from(
      stream: ResponseStream,
      metadata: { statusCode: number; headers: Record<string, string> }
    ): ResponseStream;
  }
}
