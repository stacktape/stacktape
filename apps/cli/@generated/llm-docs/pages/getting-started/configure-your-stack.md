# Configure your stack

`npx stacktape init` writes `stacktape.yml` or `stacktape.ts` in your app folder. Commit it alongside your application code so infrastructure changes go through the same pull requests. Both formats support the same AWS resources; TypeScript adds editor autocompletion, type checking, and per-stage branching.

## What `init` wrote

- **Format:** the browser wizard starts on YAML in the Review step. Toggle to TypeScript there to save `stacktape.ts`, or pass `--config-format typescript` with `--headless` or a starter.
- **Existing configs:** if your folder already has a config file, `init` leaves it untouched and writes `stacktape.generated.yml` or `stacktape.generated.ts`. Pass `--config stacktape.generated.ts` to validate or deploy that copy.
- **Empty folders:** `npx stacktape init` in an empty directory does not scaffold a starter automatically. Run `npx stacktape init --starter-project` or pick one from [Starter projects](/getting-started/starter-projects).
- **TypeScript types:** when saving `stacktape.ts`, `init` can add `stacktape` to `package.json`. If you are writing `stacktape.ts` from scratch, install it for typed resource classes and hover docs:

```bash
npm install --save-dev stacktape
```

## Reading and editing `stacktape.ts`

This example expects `./src/server.ts` to listen on port 3000 (the default). `api` reaches a private PostgreSQL database through `connectTo`. In production, `api` runs at least two containers and the database uses multiple availability zones.


Example (TypeScript):

```typescript
import {
  defineConfig,
  WebService,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  JsBundleImagePackaging
} from 'stacktape';

export default defineConfig({ projectName: 'my-app', region: 'eu-west-1' }, ({ stage, isProd }) => {
  const database = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('db-password-' + stage)
    },
    accessibility: { accessibilityMode: 'scoping-workloads-in-vpc' },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: isProd ? 'db.t4g.medium' : 'db.t4g.micro',
        multiAz: isProd
      }
    })
  });

  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    resources: {
      cpu: isProd ? 0.5 : 0.25,
      memory: isProd ? 1024 : 512
    },
    scaling: {
      minInstances: isProd ? 2 : 1,
      maxInstances: isProd ? 6 : 1
    },
    connectTo: [database]
  });

  return {
    resources: {
      database,
      api
    }
  };
});
```


- **`defineConfig({ projectName, region }, callback)`** sets the default project name and AWS region so commands inside the repo only need `--stage` (you can still override either with `--project` or `--region`).
- **`({ stage, isProd })`** are the stage you deploy and whether it counts as production. The rest is plain TypeScript: conditionals, helpers, and imported modules all work. In YAML, use `$Stage()` and `$IfProd(production, otherwise)`.
- **`connectTo: [database]`** grants `api` network access to `database` and injects connection variables such as `STP_DATABASE_CONNECTION_STRING` and `STP_DATABASE_HOST`.
- **`$Secret('db-password-' + stage)`** resolves a secret from AWS Secrets Manager at deploy time (pass a second argument like `$Secret('mainDb', 'password')` to read one key from a JSON secret).
- **`resources: { database, api }`** names the resources for [`npx stacktape logs`](/cli/logs), Console views, and [`$ResourceParam()`](/configuration/directives).


At deploy time, these two declarations compile into a standard CloudFormation stack with ECS Fargate, HTTP API Gateway, RDS, VPC networking, IAM roles, and CloudWatch log groups. [Inspect the template with `synth`](/getting-started/how-stacktape-works#from-config-to-plain-cloudformation) or customize it with [Overrides and escape hatches](/configuration/overrides-and-escape-hatches).

## Where Stacktape finds your config

Stacktape auto-detects `stacktape.ts`, `stacktape.yml`, `stacktape.yaml`, or `stacktape.js` in the current directory (or in `--cwd`). JSON configs require `--config stacktape.json`.

If more than one auto-detected config exists in the same folder, Stacktape stops with `CONFIG_FILE_AMBIGUOUS`. Pass `--config` to pick the file you want:

```bash cli-check=defaults:region
npx stacktape deploy --stage dev --config ./infra/stacktape.ts
```

## Go deeper

- [Configuration files](/configuration/configuration-files) — full `defineConfig` context, multi-file configs, and YAML mapping
- [Resources](/configuration/resources) — compute, database, networking, messaging, storage, and AI resource types
- [Connecting resources](/configuration/connecting-resources) — IAM permissions and `STP_*` variables injected by `connectTo`
- [Secrets](/configuration/secrets) — storing and rotating values in AWS Secrets Manager
- [Stages and environments](/configuration/stages-and-environments) — stage naming, conditional resources, and cross-stack outputs
- [Hooks and scripts](/configuration/hooks-and-scripts) — database migrations and lifecycle scripts
