# ConvexCustomDomains API Reference

## TypeScript definition

```typescript
import type { DomainConfiguration } from 'stacktape';

type ConvexCustomDomains = {
  /** API + WebSocket origin. Set as `CONVEX_CLOUD_ORIGIN` on the backend. */
  cloud: DomainConfiguration;
  /** HTTP-actions origin. Set as `CONVEX_SITE_ORIGIN` on the backend. */
  site: DomainConfiguration;
  /** Dashboard domain. Required if `dashboard.enabled` is `true`. */
  dashboard?: DomainConfiguration;
};
```

## Property: `cloud`

- Required: yes
- Type: `DomainConfiguration`

API + WebSocket origin. Set as `CONVEX_CLOUD_ORIGIN` on the backend.

Frontend clients connect here via the `convex-js` client. Example: `api.myapp.com`.

## Property: `site`

- Required: yes
- Type: `DomainConfiguration`

HTTP-actions origin. Set as `CONVEX_SITE_ORIGIN` on the backend.

User-defined `httpAction()` routes (webhooks, OAuth callbacks) are served here.
Example: `webhooks.myapp.com`.

## Property: `dashboard`

- Required: no
- Type: `DomainConfiguration`

Dashboard domain. Required if `dashboard.enabled` is `true`.

Example: `convex-admin.myapp.com`.
