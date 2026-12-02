# StageSleep API Reference

## TypeScript definition

```typescript
import type { StageSleepAwakeHours } from 'stacktape';

type StageSleep = {
  /** The hours the stage is awake. Outside them it sleeps. */
  awakeHours?: StageSleepAwakeHours;
  /** Resources that are never stopped, by name. */
  keepAwake?: Array<string>;
};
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
