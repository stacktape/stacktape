# AlarmEvaluation API Reference

## TypeScript definition

```typescript
type AlarmEvaluation = {
  /** How many periods (within `evaluationPeriods`) must breach the threshold to fire the alarm. */
  breachedPeriods?: number;
  /** How many recent periods to evaluate. Prevents alarms from firing on short spikes. */
  evaluationPeriods?: number;
  /** Duration of one evaluation period in seconds. Must be a multiple of 60. */
  period?: number;
};
```

## Property: `breachedPeriods`

- Required: no
- Type: `number`
- Default: `1`

How many periods (within `evaluationPeriods`) must breach the threshold to fire the alarm.

Must be ≤ `evaluationPeriods`.

## Property: `evaluationPeriods`

- Required: no
- Type: `number`
- Default: `1`

How many recent periods to evaluate. Prevents alarms from firing on short spikes.

Example: set to `5` with `breachedPeriods: 3` — the alarm fires only if the threshold is breached
in at least 3 of the last 5 periods.

## Property: `period`

- Required: no
- Type: `number`
- Default: `60`

Duration of one evaluation period in seconds. Must be a multiple of 60.
