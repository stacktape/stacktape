# LbRedirect API Reference

Redirect requests that match no integration to another address.

Resource type: `application-load-balancer`

## TypeScript definition

```typescript
import type { LbRedirectProperties } from 'stacktape';

type LbRedirect = {
  /** Configures where to redirect the request. */
  properties: LbRedirectProperties;
};
```

## Property: `properties`

- Required: yes
- Type: `LbRedirectProperties`

Configures where to redirect the request.

A redirect changes the URI, which has the format: `protocol://hostname:port/path?query`.
Unmodified URI components will retain their original values.

To avoid redirect loops, ensure that you sufficiently modify the URI.
You can reuse URI components with the following keywords: `#{protocol}`, `#{host}`, `#{port}`, `#{path}` (the leading `/` is removed), and `#{query}`.

For example, you can change the path to `/new/#{path}`, the hostname to `example.#{host}`, or the query to `#{query}&value=xyz`.
