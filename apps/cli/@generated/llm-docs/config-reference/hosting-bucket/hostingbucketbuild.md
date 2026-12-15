# HostingBucketBuild API Reference

Resource type: `hosting-bucket`

## TypeScript definition

```typescript
type HostingBucketBuild = {
  /** Command to run (e.g., `npm run build`, `vite build`, `npm run dev`). */
  command: string;
  /** Working directory for the command (relative to project root). */
  workingDirectory?: string;
};
```

## Property: `command`

- Required: yes
- Type: `string`

Command to run (e.g., `npm run build`, `vite build`, `npm run dev`).

Runs through the system shell, so `npm ci && npm run build` works as written. When `workingDirectory` has its own
`package.json`, Stacktape installs its dependencies first.

## Property: `workingDirectory`

- Required: no
- Type: `string`
- Default: `.`

Working directory for the command (relative to project root).
