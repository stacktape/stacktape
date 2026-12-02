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

The stage sleeps after `afterMinutes` (30 by default) without requests at its HTTP APIs, load balancers, function
URLs and CDNs, without messages waiting in or taken from the queues its workers connect to, and without a deploy or a
wake. When someone opens its address while
it sleeps, they see a page that says the stage is waking up and how long that takes; it reloads by itself. Other
requests get `503 Service Unavailable` with `Retry-After`. Nothing a sleeping stage receives is passed on later:
a request that arrives while it sleeps is answered and dropped. A message that arrives in a worker's queue wakes the
stage, and the worker picks it up once it runs.

With `awakeHours` as well, the stage stays awake inside the awake hours whatever the traffic. Outside them it
sleeps once nobody uses it, and a visit or a queue message wakes it.

Functions keep running while the stage sleeps, so what they connect to (`connectTo`) keeps running too. The deploy
says which resources that is.

Every request counts as use, except the probes of the uptime checks in the config: an outside monitor or a
dashboard that polls every 30 seconds keeps the stage awake. While the stage sleeps, known monitors and bots, `HEAD`
requests and requests to a load balancer's IP address are answered without waking it, and so are requests to the
AWS address (`*.elb.amazonaws.com`) of a public load balancer without custom domains or certificates.

A queue that a sleeping worker reads must keep messages for at least an hour, or the worker must be in
`keepAwake`: a message waits up to 5 minutes for the check and a few more while the stage wakes.

Containers take about a minute to wake, a stage with a stopped database several minutes. Not for WebSockets: while
the stage sleeps, a WebSocket connection cannot open. Behind a load balancer a request body larger than 1 MB is
refused while the stage sleeps.

Checking for traffic reads CloudWatch metrics every 5 minutes while the stage is awake: about $0.09 a month for
each HTTP API, load balancer, function URL and CDN of the stage, and twice that for each queue.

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
