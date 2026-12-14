# CdnCustomOrigin API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type CdnCustomOrigin = {
  /** Domain name of the external origin (e.g., `api.example.com`). */
  domainName: string;
  /** Port on the origin. Defaults to 443 for HTTPS, 80 for HTTP. */
  port?: number;
  /** Protocol for connecting to the origin. */
  protocol?: "HTTP" | "HTTPS";
};
```

## Property: `domainName`

- Required: yes
- Type: `string`

Domain name of the external origin (e.g., `api.example.com`).

## Property: `port`

- Required: no
- Type: `number`

Port on the origin. Defaults to 443 for HTTPS, 80 for HTTP.

## Property: `protocol`

- Required: no
- Type: `string: "HTTP" | "HTTPS"`
- Default: `HTTPS`

Protocol for connecting to the origin.
