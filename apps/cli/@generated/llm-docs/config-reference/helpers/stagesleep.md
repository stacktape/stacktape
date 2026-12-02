# StageSleep API Reference

## TypeScript definition

```typescript
import type { StageSleepAwakeHours, StageSleepWhenIdle } from 'stacktape';

type StageSleep = {
  /** The hours the stage is awake. Outside them it sleeps. */
  awakeHours?: StageSleepAwakeHours;
  /** Resources that are never stopped, by name. */
  keepAwake?: Array<string>;
  /** Puts the stage to sleep when nobody uses it, and wakes it when someone opens it or work arrives. */
  whenIdle?: StageSleepWhenIdleChoices;
};

/** Union choices used by the properties above. */
type StageSleepWhenIdleChoices =
  | StageSleepWhenIdle
  | "option-2";
```

## Property: `awakeHours`

- Required: no
- Type: `StageSleepAwakeHours`

The hours the stage is awake. Outside them it sleeps.

Stacktape checks every 5 minutes, so a change happens up to 5 minutes after the time you set. Without
`awakeHours` nothing happens by itself: use `stacktape stage sleep` and `stacktape stage wake`.

## Property: `keepAwake`

- Required: no
- Type: `Array<string>`

Resources that are never stopped, by name.

What a listed resource connects to (`connectTo`) keeps running as well, and so do the stage's NAT instances.
Use it for a function or a worker that must run at night: list the function, and the database it connects to
stays up.

### Example 1 (yaml)

```yaml
stackConfig:
  sleep:
    awakeHours:
      timezone: Europe/Prague
      from: '08:00'
      to: '19:00'
    keepAwake:
      - nightlyReport
```

## Property: `whenIdle`

- Required: no
- Type: `StageSleepWhenIdle | option-2`

Puts the stage to sleep when nobody uses it, and wakes it when someone opens it or work arrives.

The stage sleeps after `afterMinutes` (30 by default) without requests at its HTTP APIs and load balancers, without
messages in the queues its workers connect to, and without a deploy or a wake. When someone opens its address while
it sleeps, they see a page that says the stage is waking up and how long that takes; it reloads by itself. Other
requests get `503 Service Unavailable` with `Retry-After`. Nothing a sleeping stage receives is passed on later:
a request that arrives while it sleeps is answered and dropped. A message that arrives in a worker's queue wakes the
stage, and the worker picks it up once it runs.

With `awakeHours` as well, the stage stays awake inside the awake hours whatever the traffic. Outside them it
sleeps once nobody uses it, and a visit or a queue message wakes it.

Uptime monitors and bots do not keep the stage awake: up to 3 requests a minute (more when the config has uptime
checks) count as no traffic. While the stage sleeps, known monitors and bots, `HEAD` requests and requests to the
load balancer's IP address or AWS address (`*.elb.amazonaws.com`) are answered without waking it.

Containers take about a minute to wake, a stage with a stopped database several minutes. Not for WebSockets: while
the stage sleeps, a WebSocket connection cannot open. Behind a load balancer a request body larger than 1 MB is
refused while the stage sleeps.

Checking for traffic reads CloudWatch metrics every 5 minutes while the stage is awake: about $0.09 a month for
each HTTP API and load balancer of the stage.

Choices:
- `StageSleepWhenIdle` (`StageSleepWhenIdle`). Properties: `afterMinutes?: number`.
- `option-2`

### Example 1 (yaml)

```yaml
stackConfig:
  sleep:
    whenIdle:
      afterMinutes: 20
```
