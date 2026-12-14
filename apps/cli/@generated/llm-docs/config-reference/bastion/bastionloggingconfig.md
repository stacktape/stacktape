# BastionLoggingConfig API Reference

Resource type: `bastion`

## TypeScript definition

```typescript
import type { BastionLogging } from 'stacktape';

type BastionLoggingConfig = {
  /** Audit logs (`/var/log/audit/audit.log`) — detailed security events from the Linux audit system. */
  audit?: BastionLogging;
  /** System messages (`/var/log/messages`) — startup info, kernel messages, service logs. */
  messages?: BastionLogging;
  /** Auth logs (`/var/log/secure`) — SSH login attempts, authentication events. */
  secure?: BastionLogging;
};
```

## Property: `audit`

- Required: no
- Type: `BastionLogging`
- Default: `retentionDays: 365`

Audit logs (`/var/log/audit/audit.log`) — detailed security events from the Linux audit system.

## Property: `messages`

- Required: no
- Type: `BastionLogging`
- Default: `retentionDays: 30`

System messages (`/var/log/messages`) — startup info, kernel messages, service logs.

## Property: `secure`

- Required: no
- Type: `BastionLogging`
- Default: `retentionDays: 180`

Auth logs (`/var/log/secure`) — SSH login attempts, authentication events.
