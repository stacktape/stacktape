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

### Example 1 (yaml)

```yaml
resources:
  webApp:
    type: nuxt-web
    properties:
      appDirectory: .
      dev:
        command: npm run dev
```

### Example 2 (typescript)

```typescript
import { NuxtWeb, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const webApp = new NuxtWeb({
    appDirectory: '.',
    dev: {
      command: 'npm run dev'
    }
  });

  return { resources: { webApp } };
});
```

## Property: `workingDirectory`

- Required: no
- Type: `string`

Stacktape runs the SSR dev command in `appDirectory` and ignores `dev.workingDirectory`.
