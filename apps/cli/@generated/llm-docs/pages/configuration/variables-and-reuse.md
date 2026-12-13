# Variables and Reuse

In [TypeScript configs](/configuration/configuration-files), reuse values with standard language features: constants, helper functions, imports, and conditionals. In YAML configs, define named values under `variables` and reference them with `$Var().variableName`. Neither format needs a separate templating engine.

## Why reuse matters

Repeating ports, instance sizes, domains, or environment variables across resources makes stages drift when one copy gets updated and another doesn't. Keeping shared values in one place avoids copy-paste bugs.

## TypeScript-native reuse

Because [`defineConfig`](/configuration/configuration-files) is a regular TypeScript function, you can use constants, conditionals, loops, imports, and object spread directly.

### Shared constants

In the config below, both functions repeat `timeout: 30` and `APP_PORT: '3000'`. Extract repeated values like these into `const` declarations at the top of the callback so each value is updated in one place.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  HttpApiGateway,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const listUsers = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/list-users.ts' }),
    timeout: 30,
    environment: { APP_PORT: '3000' }
  });

  const createUser = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/create-user.ts' }),
    timeout: 30,
    environment: { APP_PORT: '3000' }
  });

  const gateway = new HttpApiGateway({});

  return { resources: { listUsers, createUser, gateway } };
});
```


### Stage-based conditional logic

Destructure `stage` from `defineConfig(({ stage }) => ...)` to branch per [stage](/configuration/stages-and-environments). Replace a fixed value like `memory: 2048` below with an expression such as `memory: stage === 'production' ? 2048 : 512`.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    memory: 2048
  });

  return { resources: { api } };
});
```


Use the same pattern for backup retention, instance counts, alarm thresholds, or conditional resources.

### Helper functions

When several resources share the same setup, extract a factory function inside `defineConfig`. This works well for [Lambda functions](/resources/compute/lambda-function) that share packaging, memory, timeout, and HTTP API integrations:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  HttpApiGateway,
  HttpApiIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const createApiFunction = (
    entryfile: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string
  ) =>
    new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({ entryfilePath: entryfile }),
      memory: 512,
      timeout: 30,
      events: [new HttpApiIntegration({ httpApiGatewayName: 'gateway', method, path })]
    });

  const listUsers = createApiFunction('./src/list-users.ts', 'GET', '/users');
  const createUser = createApiFunction('./src/create-user.ts', 'POST', '/users');
  const gateway = new HttpApiGateway({});

  return { resources: { listUsers, createUser, gateway } };
});
```


Both functions inherit `memory: 512` (MB), `timeout: 30` (seconds), and the gateway integration shape from `createApiFunction`.

### Shared modules across projects

When several Stacktape projects share tags, timeouts, or scaling defaults, export them from a shared TypeScript file or internal npm package:

```typescript
// shared/defaults.ts
export const defaultTags = { team: 'platform', managedBy: 'stacktape' };
export const defaultTimeout = 30;
export const defaultMemory = 512;
```

Import these constants into each project's `stacktape.ts`. Run each project's type check to catch incompatible changes to shared values.

### Other TypeScript patterns

- **Object spreading**: define a shared object (`const sharedEnv = { LOG_LEVEL: 'info', NODE_ENV: 'production' }`) and spread it into each resource (`environment: { ...sharedEnv, SERVICE_NAME: 'api' }`), overriding individual keys as needed.
- **Conditional resources**: spread resources into the returned object only for matching stages (`{ api, ...(isProduction ? { metricsExporter } : {}) }`). Omitted resources are not created.
- **Dynamic resource generation**: build `resources` from an array with `Array.map()` and `Object.fromEntries()`. Keep generated resource keys alphanumeric (`/^[a-z0-9]+$/i`), since Stacktape rejects hyphens and underscores in resource names.

## The variables property

The top-level `variables` property defines named values that you reference with the [`$Var()` directive](/configuration/directives), for example `$Var().variableName`. It works in both YAML and TypeScript configs, and is mainly useful in YAML where language-level constants aren't available.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' })
  });

  return {
    variables: {
      appPort: 3000,
      apiDomain: 'api.example.com'
    },
    resources: { api }
  };
});
```


Variables can hold strings, numbers, booleans, objects, or arrays. Reference them with `$Var().variableName`:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    environment: {
      APP_PORT: '$Var().appPort',
      API_DOMAIN: '$Var().apiDomain'
    }
  });

  return {
    variables: {
      appPort: '3000',
      apiDomain: 'api.example.com'
    },
    resources: { api }
  };
});
```


### When to use variables vs TypeScript constants

| Approach | Best for | Tradeoffs |
| --- | --- | --- |
| TypeScript `const` | TypeScript configs | Type checking, autocomplete, conditionals, refactoring |
| `variables` + `$Var()` | YAML configs | Works without TypeScript; no type checking or autocomplete |

## Custom directives

To compute a value before template synthesis, register a [custom directive](/configuration/directives) under `directives` in YAML or TypeScript. Point it at a `.js`, `.ts`, or `.py` file.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' })
  });

  return {
    directives: [{ name: 'FetchConfig', filePath: './directives/fetch-config.ts' }],
    resources: { api }
  };
});
```


Call `$FetchConfig()` in the config to run the example file's default export. Stacktape passes the directive arguments to the function and uses its return value. For Python, the default handler is `main`.

In TypeScript configs, regular imports and functions inside `stacktape.ts` usually replace custom directives with less indirection.

## Reusable scripts and hooks

For reusable operational commands rather than config values, Stacktape provides:

- **Scripts**: named commands or code files run with [`stacktape script run`](/cli/script-run) or from hooks. Scripts support [`connectTo`](/configuration/connecting-resources) for connection environment variables and come in three types: `local-script` (runs on your machine or CI), `local-script-with-bastion-tunneling` (tunnels to VPC resources), and `bastion-script` (runs on a bastion inside your VPC).
- **Hooks**: attach scripts to `deploy`, `delete`, or `dev` lifecycle events (for example, building a frontend before deploy or running database migrations after deploy).

See [hooks and scripts](/configuration/hooks-and-scripts) for details.

## When NOT to use reuse

Over-abstracting a config makes it harder to read and review:

- **One occurrence**: keep it inline.
- **Two occurrences**: extract only if the values must stay in sync.
- **Three or more**: extract into a constant or helper.
- **Factory functions**: use only while the shared resource shape stays uniform; once resources diverge, inline definitions are clearer.

## FAQ

### Can I use environment variables in my stacktape.ts?

Yes. `stacktape.ts` runs as normal TypeScript, so you can read `process.env` during config evaluation for CI tokens or build flags you don't want to commit.

### How do I share configuration across multiple Stacktape projects?

Export shared constants, helper functions, or partial resource configs from a local module or internal npm package and import them into each project's `stacktape.ts`.

### What happens to variables at runtime?

`variables` and TypeScript constants exist only while Stacktape evaluates your config before deployment. To expose a value to running Lambda functions or containers, pass it in the resource's `environment` property.

### When should I use a custom directive instead of inline TypeScript?

Use custom directives in YAML configs when you need computed values at config-evaluation time. In TypeScript configs, import and call functions directly inside `stacktape.ts`.

### Can I generate resources dynamically in a loop?

Yes. Use loops or `Array.map()` inside `defineConfig` to build the `resources` object dynamically. Make sure every generated key is alphanumeric (`/^[a-z0-9]+$/i`).

### Should I use one stacktape.ts or split into multiple files?

Stacktape reads one entry config file, which can import any number of TypeScript modules. Keep small projects in a single `stacktape.ts`, and split larger configs (10+ resources) into files such as `api.ts`, `database.ts`, and `workers.ts` imported by `stacktape.ts`. Stacktape deploys the merged config identically.

### How do Stacktape config variables compare to CloudFormation parameters?

Stacktape evaluates `variables` and TypeScript constants before it generates the CloudFormation template. Values that contain runtime directives can still resolve during deployment. CloudFormation parameters resolve inside AWS during stack deployment. For sensitive values that shouldn't appear in plaintext in the template, use [`$Secret()`](/configuration/secrets) instead of `variables`.
