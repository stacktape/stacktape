# EnvironmentVar API Reference

## TypeScript definition

```typescript
type EnvironmentVar = {
  /** Environment variable name (e.g., `DATABASE_URL`, `API_KEY`). */
  name: string;
  /** Environment variable value. Numbers and booleans are converted to strings. */
  value: string | number | boolean;
};
```

## Property: `name`

- Required: yes
- Type: `string`

Environment variable name (e.g., `DATABASE_URL`, `API_KEY`).

## Property: `value`

- Required: yes
- Type: `string | number | boolean`

Environment variable value. Numbers and booleans are converted to strings.
