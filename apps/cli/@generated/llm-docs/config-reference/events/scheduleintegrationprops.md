# ScheduleIntegrationProps API Reference

## TypeScript definition

```typescript
import type { EventInputTransformer } from 'stacktape';

type ScheduleIntegrationProps = {
  /** The schedule rate or cron expression. */
  scheduleRate: string;
  /** Whether the schedule runs. */
  enabled?: boolean;
  /** A fixed JSON object to be passed as the event payload. */
  input?: unknown;
  /** A JSONPath expression to extract a portion of the event to pass to the target. */
  inputPath?: string;
  /** Customizes the event payload sent to the target. */
  inputTransformer?: EventInputTransformer;
};
```

## Property: `scheduleRate`

- Required: yes
- Type: `string`

The schedule rate or cron expression.

Examples: `rate(2 hours)`, `cron(0 10 * * ? *)`

## Property: `enabled`

- Required: no
- Type: `boolean`
- Default: `true`

Whether the schedule runs.

Set to `false` to deploy the schedule without running it, for example to pause a job while keeping its
configuration. Setting it back to `true` resumes it from the next scheduled time.

## Property: `input`

- Required: no
- Type: `unknown`

A fixed JSON object to be passed as the event payload.

If you need to customize the payload based on the event, use `inputTransformer` instead.
You can only use one of `input`, `inputPath`, or `inputTransformer`.

## Property: `inputPath`

- Required: no
- Type: `string`

A JSONPath expression to extract a portion of the event to pass to the target.

This is useful for forwarding only a specific part of the event payload.
You can only use one of `input`, `inputPath`, or `inputTransformer`.

## Property: `inputTransformer`

- Required: no
- Type: `EventInputTransformer`

Customizes the event payload sent to the target.

This allows you to extract values from the original event and use them to construct a new payload.
You can only use one of `input`, `inputPath`, or `inputTransformer`.
