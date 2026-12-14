# LambdaUrlConfig API Reference

Resource type: `function`

## TypeScript definition

```typescript
import type { LambdaUrlCorsConfig } from 'stacktape';

type LambdaUrlConfig = {
  /** Enable the function URL. */
  enabled: boolean;
  /** Who can call this URL. */
  authMode?: "AWS_IAM" | "NONE";
  /** CORS settings for the function URL. Overrides any CORS headers from the function itself. */
  cors?: LambdaUrlCorsConfig;
  /** Stream the response progressively instead of buffering the entire response. */
  responseStreamEnabled?: boolean;
};
```

## Property: `enabled`

- Required: yes
- Type: `boolean`

Enable the function URL.

## Property: `authMode`

- Required: no
- Type: `string: "AWS_IAM" | "NONE"`
- Default: `NONE`

Who can call this URL.

`NONE` — public, anyone can call it.
`AWS_IAM` — only authenticated AWS users/roles with invoke permission.

## Property: `cors`

- Required: no
- Type: `LambdaUrlCorsConfig`

CORS settings for the function URL. Overrides any CORS headers from the function itself.

## Property: `responseStreamEnabled`

- Required: no
- Type: `boolean`

Stream the response progressively instead of buffering the entire response.

Improves Time to First Byte and increases max response size from 6 MB to 20 MB.
Requires using the AWS streaming handler pattern in your code.
