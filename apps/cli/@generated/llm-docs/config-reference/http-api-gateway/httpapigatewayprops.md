# HttpApiGatewayProps API Reference

Resource type: `http-api-gateway`

## TypeScript definition

```typescript
import type { CdnConfiguration, DomainConfiguration, HttpApiAccessLogsConfig, HttpApiCorsConfig, HttpApiGatewayAlarm } from 'stacktape';

type HttpApiGatewayProps = {
  /** Alarms for this API Gateway (merged with global alarms from the Stacktape Console). */
  alarms?: Array<HttpApiGatewayAlarm>;
  /** Put a CDN (CloudFront) in front of this API for caching and lower latency worldwide. */
  cdn?: CdnConfiguration;
  /** CORS settings. Overrides any CORS headers from your application code. */
  cors?: HttpApiCorsConfig;
  /** Custom domains (e.g., `api.example.com`). Stacktape auto-creates DNS records and TLS certificates. */
  customDomains?: Array<DomainConfiguration>;
  /** Global alarm names to exclude from this API Gateway. */
  disabledGlobalAlarms?: Array<string>;
  /** Access logging (request ID, IP, method, status, etc.). Viewable with `stacktape logs`. */
  logging?: HttpApiAccessLogsConfig;
  /** Lambda event payload format. `2.0` is simpler and recommended for new projects. */
  payloadFormat?: "1.0" | "2.0";
};
```

## Property: `alarms`

- Required: no
- Type: `Array<HttpApiGatewayAlarm>`

Alarms for this API Gateway (merged with global alarms from the Stacktape Console).

## Property: `cdn`

- Required: no
- Type: `CdnConfiguration`

Put a CDN (CloudFront) in front of this API for caching and lower latency worldwide.

## Property: `cors`

- Required: no
- Type: `HttpApiCorsConfig`

CORS settings. Overrides any CORS headers from your application code.

## Property: `customDomains`

- Required: no
- Type: `Array<DomainConfiguration>`

Custom domains (e.g., `api.example.com`). Stacktape auto-creates DNS records and TLS certificates.

Your domain must be added as a Route53 hosted zone in your AWS account first.

## Property: `disabledGlobalAlarms`

- Required: no
- Type: `Array<string>`

Global alarm names to exclude from this API Gateway.

## Property: `logging`

- Required: no
- Type: `HttpApiAccessLogsConfig`

Access logging (request ID, IP, method, status, etc.). Viewable with `stacktape logs`.

## Property: `payloadFormat`

- Required: no
- Type: `string: "1.0" | "2.0"`

Lambda event payload format. `2.0` is simpler and recommended for new projects.

Only used if not overridden at the integration level.
