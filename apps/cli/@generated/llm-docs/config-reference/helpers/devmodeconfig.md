# DevModeConfig API Reference

Dev Mode Configuration

## TypeScript definition

```typescript
type DevModeConfig = {
  /** Use the deployed AWS resource instead of a local emulation. */
  remote?: boolean;
};
```

## Property: `remote`

- Required: no
- Type: `boolean`
- Default: `false`

Use the deployed AWS resource instead of a local emulation.

By default, databases, Redis, and DynamoDB run locally in Docker during dev mode.
Set to `true` to connect to the real deployed resource instead (must be deployed first).

Useful when local emulation doesn't match production behavior closely enough,
or when you need to work with real data.
