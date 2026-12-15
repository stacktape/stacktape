# EventBusProps API Reference

Resource type: `event-bus`

## TypeScript definition

```typescript
import type { EventBusArchivation } from 'stacktape';

type EventBusProps = {
  /** Archive events to store and replay them later. Useful for debugging, testing, or error recovery. */
  archivation?: EventBusArchivation;
  /** Partner event source name. Only needed for receiving events from third-party SaaS integrations. */
  eventSourceName?: string;
};
```

## Property: `archivation`

- Required: no
- Type: `EventBusArchivation`

Archive events to store and replay them later. Useful for debugging, testing, or error recovery.

## Property: `eventSourceName`

- Required: no
- Type: `string`

Partner event source name. Only needed for receiving events from third-party SaaS integrations.
