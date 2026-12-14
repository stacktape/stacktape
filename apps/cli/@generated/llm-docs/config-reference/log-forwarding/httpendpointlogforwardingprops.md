# HttpEndpointLogForwardingProps API Reference

## TypeScript definition

```typescript
type HttpEndpointLogForwardingProps = {
  /** HTTPS endpoint URL where logs are sent. */
  endpointUrl: string;
  /** Auth credential sent in `X-Amz-Firehose-Access-Key` header. Store as `$Secret()` for security. */
  accessKey?: string;
  /** Compress request body with GZIP to reduce transfer costs. */
  gzipEncodingEnabled?: boolean;
  /** Extra metadata sent in the `X-Amz-Firehose-Common-Attributes` header. */
  parameters?: unknown;
  /** Total retry time (seconds) before sending failed logs to a backup S3 bucket. */
  retryDuration?: number;
};
```

## Property: `endpointUrl`

- Required: yes
- Type: `string`

HTTPS endpoint URL where logs are sent.

## Property: `accessKey`

- Required: no
- Type: `string`

Auth credential sent in `X-Amz-Firehose-Access-Key` header. Store as `$Secret()` for security.

## Property: `gzipEncodingEnabled`

- Required: no
- Type: `boolean`
- Default: `false`

Compress request body with GZIP to reduce transfer costs.

## Property: `parameters`

- Required: no
- Type: `unknown`

Extra metadata sent in the `X-Amz-Firehose-Common-Attributes` header.

## Property: `retryDuration`

- Required: no
- Type: `number`
- Default: `300`

Total retry time (seconds) before sending failed logs to a backup S3 bucket.
