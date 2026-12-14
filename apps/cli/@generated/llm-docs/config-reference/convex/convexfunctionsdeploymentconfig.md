# ConvexFunctionsDeploymentConfig API Reference

## TypeScript definition

```typescript
type ConvexFunctionsDeploymentConfig = {
  /** Custom command to deploy Convex functions. */
  command?: string;
  /** Whether Stacktape should deploy Convex functions after infrastructure deploy. */
  enabled?: boolean;
  /** Working directory for the deploy command. */
  workingDirectory?: string;
};
```

## Property: `command`

- Required: no
- Type: `string`

Custom command to deploy Convex functions.

Stacktape injects `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` into the command
environment. If omitted, Stacktape runs:

`npx convex deploy --codegen disable --typecheck try`

Examples: `pnpm convex deploy --codegen disable`, `bunx convex deploy --typecheck disable`.

## Property: `enabled`

- Required: no
- Type: `boolean`
- Default: `true`

Whether Stacktape should deploy Convex functions after infrastructure deploy.

## Property: `workingDirectory`

- Required: no
- Type: `string`

Working directory for the deploy command.

Defaults to the project directory containing `appDirectory` when `appDirectory` points at a
`convex/` folder.
