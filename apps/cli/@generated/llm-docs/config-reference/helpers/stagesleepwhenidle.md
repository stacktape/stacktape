# StageSleepWhenIdle API Reference

## TypeScript definition

```typescript
type StageSleepWhenIdle = {
  /** How long the stage must go unused before it sleeps, in minutes. At least 10. */
  afterMinutes?: number;
};
```

## Property: `afterMinutes`

- Required: no
- Type: `number`
- Default: `30`

How long the stage must go unused before it sleeps, in minutes. At least 10.

A deploy and a wake start the count again. A short time saves more and makes the next visitor wait more often.
