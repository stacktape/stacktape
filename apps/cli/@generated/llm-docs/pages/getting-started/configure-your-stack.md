# Configure your stack

When you save a proposal, `npx stacktape init` writes `stacktape.yml` or `stacktape.ts` in the app folder. Commit it alongside your application code so infrastructure changes are reviewed in the same pull requests. Both formats support the same AWS resources. Use TypeScript when you want editor autocompletion, type checking, or per-stage branching.

## What `init` wrote

The browser wizard starts on YAML in the Review step. Switch the format toggle there to save `stacktape.ts` instead, or pass `--config-format typescript` when running `--headless` or starting from a starter.

If your folder already has a config file, `init` leaves it untouched and writes `stacktape.generated.yml` or `stacktape.generated.ts`. To deploy or validate that generated file, pass `--config stacktape.generated.ts` (use the actual filename). A later run can replace the generated copy.

Running `npx stacktape init` in an empty directory does not start a starter project automatically. To scaffold an example in a new folder, run `npx stacktape init --starter-project` or pick one from [Starter projects](/getting-started/starter-projects).

When you save a TypeScript config, `init` can add or update the `stacktape` dependency in `package.json`. Run the install command it prints. If you are writing `stacktape.ts` from scratch, install it for typed resource classes and editor hover docs:

```bash
npm install --save-dev stacktape
```

## Reading and editing `stacktape.ts`

This example runs a Node.js server from `./src/server.ts` on port 3000. The `api` service can reach a private PostgreSQL database because it lists the database in `connectTo`. In production, the service runs at least two containers and the database uses multiple availability zones.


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
export default defineConfig({ projectName: 'my-app', region: 'eu-west-1' }, ({ stage }) => {
  const isProduction = stage === 'production';

  const database = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('db-password-' + stage)
    },
    accessibility: { accessibilityMode: 'scoping-workloads-in-vpc' },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: isProduction ? 'db.t4g.medium' : 'db.t4g.micro',
        multiAz: isProduction
      }
    })
  });

  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/server.ts'
    }),
    resources: {
      cpu: isProduction ? 0.5 : 0.25,
      memory: isProduction ? 1024 : 512
    },
    scaling: {
      minInstances: isProduction ? 2 : 1,
      maxInstances: isProduction ? 6 : 1
    },
    connectTo: [database]
  });

  return {
    resources: { database, api }
  };
});
```


- **`defineConfig({ projectName, region }, callback)`** sets the default project name and AWS region as plain strings. With both declared here, commands inside the repository only need `--stage` (for example `npx stacktape deploy --stage dev`), and passing `--project` or `--region` on the command line still overrides them.
- **`({ stage })`** passes the deploy-time stage name into plain TypeScript. Standard conditionals, helper functions, and separate imported modules all work.
- **`connectTo: [database]`** gives `api` network access to `database` and injects connection variables such as `STP_DATABASE_CONNECTION_STRING` and `STP_DATABASE_HOST` into the container.
- **`$Secret('db-password-' + stage)`** resolves a secret from AWS Secrets Manager at deploy time so credentials stay out of Git.
- **`resources: { database, api }`** names the two resources. Use those names with [`npx stacktape logs`](/cli/logs) or [`$ResourceParam()`](/configuration/directives).

At deploy time, Stacktape compiles these two declarations into a standard CloudFormation stack with the ECS Fargate service, HTTP API Gateway, RDS instance, VPC networking, IAM roles, and CloudWatch log groups. With AWS credentials configured, inspect the template without deploying anything.

```bash
npx stacktape synth --stage dev --region eu-west-1 --profile my-dev-account
```

If you need an AWS setting Stacktape does not expose directly, use `overrides`, `transforms`, raw `cloudformationResources`, or AWS CDK constructs. See [Overrides and escape hatches](/configuration/overrides-and-escape-hatches).

## Where Stacktape finds your config

Stacktape auto-detects `stacktape.ts`, `stacktape.yml`, `stacktape.yaml`, or `stacktape.js` in the current directory (or in `--cwd`). JSON configs are not auto-detected; pass `--config stacktape.json` explicitly.

If a directory contains more than one auto-detected config file (for example an old `stacktape.yml` next to a new `stacktape.ts`), Stacktape stops with `CONFIG_FILE_AMBIGUOUS` instead of guessing. Pass `--config` to select the file you want to deploy.

```bash
npx stacktape deploy --stage dev --region eu-west-1 --profile my-dev-account --config ./infra/stacktape.ts
```

## Go deeper

- [Configuration files](/configuration/configuration-files) covers the full `defineConfig` context (`stage`, `region`, `projectName`, `command`, `cliArgs`, `awsProfile`, `user`), multi-file configs, and how YAML maps to TypeScript.
- [Resources](/configuration/resources) lists all supported compute, database, networking, messaging, storage, and AI resource types.
- [Connecting resources](/configuration/connecting-resources) lists the IAM permissions and `STP_*` environment variables injected by `connectTo`.
- [Secrets](/configuration/secrets) explains how to store and rotate values in AWS Secrets Manager.
- [Stages and environments](/configuration/stages-and-environments) covers stage naming, conditional resources, and cross-stack outputs.
- [Hooks and scripts](/configuration/hooks-and-scripts) covers database migrations and deploy lifecycle scripts.
