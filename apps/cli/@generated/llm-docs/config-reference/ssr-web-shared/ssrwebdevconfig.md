# SsrWebDevConfig API Reference

Dev server configuration shared by all SSR web resources

## TypeScript definition

```typescript
type SsrWebDevConfig = {
  /** Override the default dev server command (e.g., `npm run dev`). */
  command?: string;
  /** Working directory for the dev command, relative to project root. */
  workingDirectory?: string;
};
```

## Property: `command`

- Required: no
- Type: `string`

Override the default dev server command (e.g., `npm run dev`).

## Property: `workingDirectory`

- Required: no
- Type: `string`

Working directory for the dev command, relative to project root.
