# SqsQueueEventBusIntegration API Reference

Routes events from an EventBridge event bus to this queue when they match a specified pattern.

Resource type: `sqs-queue`

## TypeScript definition

```typescript
import type { SqsQueueEventBusIntegrationProps } from 'stacktape';

type SqsQueueEventBusIntegration = {
  /** Properties of the integration */
  properties: SqsQueueEventBusIntegrationProps;
};
```

## Property: `properties`

- Required: yes
- Type: `SqsQueueEventBusIntegrationProps`

Properties of the integration
