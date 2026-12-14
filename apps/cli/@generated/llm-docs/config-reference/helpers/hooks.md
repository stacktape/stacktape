# Hooks API Reference

## TypeScript definition

```typescript
import type { NamedScriptLifecycleHook } from 'stacktape';

type Hooks = {
  /** Scripts to run after syncing bucket contents. */
  afterBucketSync?: Array<NamedScriptLifecycleHook>;
  /** Scripts to run after deleting the stack. */
  afterDelete?: Array<NamedScriptLifecycleHook>;
  /** Scripts to run after deploying. Common use: run database migrations, seed data. */
  afterDeploy?: Array<NamedScriptLifecycleHook>;
  /** Scripts to run after dev mode exits. */
  afterDev?: Array<NamedScriptLifecycleHook>;
  /** Scripts to run before syncing bucket contents. */
  beforeBucketSync?: Array<NamedScriptLifecycleHook>;
  /** Scripts to run before deleting the stack. Common use: export data, clean up external resources. */
  beforeDelete?: Array<NamedScriptLifecycleHook>;
  /** Scripts to run before deploying. Common use: build frontend, lint code. */
  beforeDeploy?: Array<NamedScriptLifecycleHook>;
  /** Scripts to run before starting dev mode. */
  beforeDev?: Array<NamedScriptLifecycleHook>;
};
```

## Property: `afterBucketSync`

- Required: no
- Type: `Array<NamedScriptLifecycleHook>`

Scripts to run after syncing bucket contents.

## Property: `afterDelete`

- Required: no
- Type: `Array<NamedScriptLifecycleHook>`

Scripts to run after deleting the stack.

Only runs when `--config` and `--stage` are provided to the delete command.

## Property: `afterDeploy`

- Required: no
- Type: `Array<NamedScriptLifecycleHook>`

Scripts to run after deploying. Common use: run database migrations, seed data.

## Property: `afterDev`

- Required: no
- Type: `Array<NamedScriptLifecycleHook>`

Scripts to run after dev mode exits.

## Property: `beforeBucketSync`

- Required: no
- Type: `Array<NamedScriptLifecycleHook>`

Scripts to run before syncing bucket contents.

## Property: `beforeDelete`

- Required: no
- Type: `Array<NamedScriptLifecycleHook>`

Scripts to run before deleting the stack. Common use: export data, clean up external resources.

Only runs when `--config` and `--stage` are provided to the delete command.

## Property: `beforeDeploy`

- Required: no
- Type: `Array<NamedScriptLifecycleHook>`

Scripts to run before deploying. Common use: build frontend, lint code.

## Property: `beforeDev`

- Required: no
- Type: `Array<NamedScriptLifecycleHook>`

Scripts to run before starting dev mode.
