# SpendProtectionAlarm API Reference

## TypeScript definition

```typescript
type SpendProtectionAlarm = {
  /** The spend in US dollars an hour below which nothing alerts, whatever its normal. Before a resource has 24 hours
of history, it alerts only above this. */
  minimumUsdPerHour?: number;
  /** How many times its normal a resource must spend before it alerts.

The normal is a busy five minutes of the last 7 days: the 99th percentile of its five-minute estimates, leaving
out earlier alerts. */
  timesNormal?: number;
};
```

## Property: `minimumUsdPerHour`

- Required: no
- Type: `number`
- Default: `1`

The spend in US dollars an hour below which nothing alerts, whatever its normal. Before a resource has 24 hours
of history, it alerts only above this.

## Property: `timesNormal`

- Required: no
- Type: `number`
- Default: `5`

How many times its normal a resource must spend before it alerts.

The normal is a busy five minutes of the last 7 days: the 99th percentile of its five-minute estimates, leaving
out earlier alerts.
