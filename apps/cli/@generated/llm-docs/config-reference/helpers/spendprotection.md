# SpendProtection API Reference

## TypeScript definition

```typescript
import type { SpendProtectionAlarm } from 'stacktape';

type SpendProtection = {
  /** When to alert.

A resource needs 24 hours of history before Stacktape knows its normal. Until then, it alerts only when the
resource spends more than `minimumUsdPerHour`. After that, it alerts when the resource spends more than
`timesNormal` times its normal and more than `minimumUsdPerHour`.

`false` turns spend protection off for this stage. */
  alarm?: SpendProtectionAlarmChoices;
  /** What to do about a cause that can be stopped without losing work.

`ask`: propose the stop and wait for a person to approve it.
`automatic`: stop it right away, but only by disabling the queue trigger of a function whose only way in is one
SQS queue of this stack (messages wait in the queue). Setting a function's concurrency to 0 always waits for a
person. Container services are only alerted on: the alert says how to lower the service's maximum number of
tasks in the config.
`never`: only alert.

Left out, it is `automatic` on a stage that is known not to be production (`stageType: non-production`, the type
chosen in the Console, or a name such as `dev` or `staging`), and `ask` everywhere else. A launch or a scheduled
batch can look like a runaway, which is why production asks.

Nothing is stopped within 30 minutes after a deploy finishes, or before a resource has 24 hours of history. Every
stop ends by itself after at most 24 hours, earlier for a queue whose messages would otherwise expire, and
`stacktape spend undo` ends it at any time. A deploy or a rollback ends every stop and drops every proposal. */
  stop?: "ask" | "automatic" | "never";
};

/** Union choices used by the properties above. */
type SpendProtectionAlarmChoices =
  | SpendProtectionAlarm
  | "option-2";
```

## Property: `alarm`

- Required: no
- Type: `SpendProtectionAlarm | option-2`
- Default: `true`

When to alert.

A resource needs 24 hours of history before Stacktape knows its normal. Until then, it alerts only when the
resource spends more than `minimumUsdPerHour`. After that, it alerts when the resource spends more than
`timesNormal` times its normal and more than `minimumUsdPerHour`.

`false` turns spend protection off for this stage.

Choices:
- `SpendProtectionAlarm` (`SpendProtectionAlarm`). Properties: `timesNormal?: number`, `minimumUsdPerHour?: number`.
- `option-2`

## Property: `stop`

- Required: no
- Type: `string: "ask" | "automatic" | "never"`

What to do about a cause that can be stopped without losing work.

`ask`: propose the stop and wait for a person to approve it.
`automatic`: stop it right away, but only by disabling the queue trigger of a function whose only way in is one
SQS queue of this stack (messages wait in the queue). Setting a function's concurrency to 0 always waits for a
person. Container services are only alerted on: the alert says how to lower the service's maximum number of
tasks in the config.
`never`: only alert.

Left out, it is `automatic` on a stage that is known not to be production (`stageType: non-production`, the type
chosen in the Console, or a name such as `dev` or `staging`), and `ask` everywhere else. A launch or a scheduled
batch can look like a runaway, which is why production asks.

Nothing is stopped within 30 minutes after a deploy finishes, or before a resource has 24 hours of history. Every
stop ends by itself after at most 24 hours, earlier for a queue whose messages would otherwise expire, and
`stacktape spend undo` ends it at any time. A deploy or a rollback ends every stop and drops every proposal.
