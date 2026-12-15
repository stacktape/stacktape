# Variables and Reuse

In [TypeScript configs](/configuration/configuration-files), reuse values with plain TypeScript: constants, helper functions, imports, and conditionals. In YAML configs, define named values under `variables` and reference them with `$Var().variableName`. Neither format needs a separate templating language.

## TypeScript-native reuse

Because [`defineConfig`](/configuration/configuration-files) is a regular TypeScript function, you can use constants, conditionals, loops, imports, and object spread directly.

### Shared constants

Extract repeated values into `const` declarations at the top of the callback so each value changes in one place:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  HttpApiGateway,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const timeout = 30;
  const environment = { APP_PORT: '3000' };

  const listUsers = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/list-users.ts' }),
    timeout,
    environment
  });

  const createUser = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/create-user.ts' }),
    timeout,
    environment
  });

  const gateway = new HttpApiGateway({});

  return {
    resources: {
      listUsers,
      createUser,
      gateway
    }
  };
});
```


### Different values in production

The `defineConfig` callback receives `isProd` and `stage`, so a value can differ per [stage](/configuration/stages-and-environments). Use the same pattern for instance counts, backup retention, or conditional resources.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(({ isProd }) => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    memory: isProd ? 2048 : 512
  });

  return {
    resources: {
      api
    }
  };
});
```


### Helper functions

When several resources share the same setup, such as [Lambda functions](/resources/compute/lambda-function) with the same memory, timeout, and HTTP API gateway wiring, extract a factory function inside `defineConfig`:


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
  const gateway = new HttpApiGateway({});

  const createApiFunction = (
    entryfile: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string
  ) =>
    new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({ entryfilePath: entryfile }),
      memory: 512,
      timeout: 30,
      events: [new HttpApiIntegration({ httpApiGatewayName: gateway, method, path })]
    });

  const listUsers = createApiFunction('./src/list-users.ts', 'GET', '/users');
  const createUser = createApiFunction('./src/create-user.ts', 'POST', '/users');

  return {
    resources: {
      listUsers,
      createUser,
      gateway
    }
  };
});
```


### Shared modules across projects

Export shared tags, timeouts, or scaling defaults from a shared TypeScript file or internal npm package and import them into each project's `stacktape.ts`:

```typescript
// shared/defaults.ts
export const defaultTags = { team: 'platform', managedBy: 'stacktape' };
export const defaultTimeout = 30;
export const defaultMemory = 512;
```

### Other TypeScript patterns

- **Object spreading**: define `const sharedEnv = { LOG_LEVEL: 'info', NODE_ENV: 'production' }` and spread it into each resource (`environment: { ...sharedEnv, SERVICE_NAME: 'api' }`).
- **Conditional resources**: spread resources into the returned object only for matching stages (`{ api, ...(isProduction ? { metricsExporter } : {}) }`). Omitted resources aren't created.
- **Dynamic resource generation**: build `resources` with `Array.map()` and `Object.fromEntries()`. Keep generated keys alphanumeric (`/^[a-z0-9]+$/i`), because Stacktape rejects hyphens and underscores.

## The variables property

The top-level `variables` property defines named values (strings, numbers, booleans, objects, or arrays) referenced with [`$Var()`](/configuration/directives), for example `$Var().appPort`. It works in both YAML and TypeScript, and is mainly useful in YAML where language-level constants aren't available.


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
    resources: {
      api
    }
  };
});
```


| Approach | Best for | Tradeoffs |
| --- | --- | --- |
| TypeScript `const` | TypeScript configs | Type checking, autocomplete, conditionals, refactoring |
| `variables` + `$Var()` | YAML configs | Works without TypeScript; no type checking or autocomplete |

## Custom directives

Register a [custom directive](/configuration/directives) under `directives` pointing to a `.js`, `.ts`, or `.py` file to compute a value before template synthesis:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' })
  });

  return {
    directives: [{ name: 'FetchConfig', filePath: './directives/fetch-config.ts' }],
    resources: {
      api
    }
  };
});
```


Calling `$FetchConfig()` runs the file's default export (or `main` in Python) with the directive arguments and inserts its return value. In TypeScript configs, plain imports and function calls replace custom directives with less indirection.

## Reusable scripts and hooks

For reusable operational commands instead of config values, see [Hooks and scripts](/configuration/hooks-and-scripts):

- **Scripts**: named commands (`local-script`, `local-script-with-bastion-tunneling`, or `bastion-script`) with `connectTo` support, run via [`stacktape script run`](/cli/script-run) or from hooks.
- **Hooks**: attach scripts to `deploy`, `delete`, or `dev` lifecycle events.

## When to extract vs keep inline

- **One occurrence**: keep it inline.
- **Two occurrences**: extract only if the values must stay in sync.
- **Three or more**: extract into a constant or helper.
- **Factory functions**: keep them only while the shared resource shape stays uniform; once resources diverge, inline definitions are easier to read.

## FAQ

### Can I use environment variables in my stacktape.ts?

Yes. `stacktape.ts` runs as normal TypeScript, so you can read `process.env` during config evaluation for CI tokens or build flags you don't want to commit.

### What happens to variables at runtime?

`variables` and TypeScript constants exist only while Stacktape evaluates your config before deployment. To expose a value to a running function or container, pass it in `environment`.

### Should I use one stacktape.ts or split into multiple files?

Stacktape reads one entry file, which can import any number of TypeScript modules. Keep small projects in one `stacktape.ts` and split larger configs (10+ resources) into imported files like `api.ts`, `database.ts`, and `workers.ts`.

### How do Stacktape config variables compare to CloudFormation parameters?

`variables` and TypeScript constants evaluate before Stacktape generates the CloudFormation template, whereas CloudFormation parameters resolve inside AWS during stack deployment. Never store sensitive values in `variables`. Use [`$Secret()`](/configuration/secrets) so plaintext stays out of the template.
