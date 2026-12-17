# SsrWebDevConfig API Reference

Dev server configuration shared by all SSR web resources

## TypeScript definition

```typescript
type SsrWebDevConfig = {
  /** Override the default dev server command (e.g., `npm run dev`). */
  command?: string;
  /** Stacktape runs the SSR dev command in `appDirectory` and ignores `dev.workingDirectory`. */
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

Stacktape runs the SSR dev command in `appDirectory` and ignores `dev.workingDirectory`.
