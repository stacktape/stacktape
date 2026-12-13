# Stages and Environments

A Stacktape stage is a named deployment of your project, such as `dev`, `staging`, or `production`. Each stage maps to its own AWS CloudFormation stack, so you can deploy cheap dev resources, a staging environment, and a redundant production stack from one `stacktape.ts` file.

## Why stages exist

Without stages, running separate environments means maintaining parallel config files or error-prone resource naming. Stages pass the environment name into your configuration: you write one `stacktape.ts`, branch on `stage` where sizing, secrets, or domains differ, and Stacktape provisions an independent stack per stage.

Because each stage has its own CloudFormation stack and resources, a dev deploy updates the dev stack. If you explicitly share a database, both stages can change its data. Stages also map naturally to CI/CD branches (for example, `main` to `production` and pull requests to temporary preview stages).

## How stages work

### Stack naming

Stacktape names each CloudFormation stack `{projectName}-{stage}`:

```
{projectName}-{stage}
```

A project named `my-api` deployed to `dev` creates the stack `my-api-dev`; deploying to `production` creates `my-api-production`. Each stack provisions its own databases, functions, queues, and storage.

### Stage name constraints

A stage name has at least 2 characters and contains only lowercase letters, numbers and hyphens. The project name, a hyphen and the stage form the CloudFormation stack name, which can have at most 128 characters. Examples of valid stage names: `dev`, `staging`, `production`, `pr-42`, `dev-john`.


> **Warning:** Keep stage names short. The combined project name + stage forms the CloudFormation stack name and the names of AWS
  resources. When a resource name would be longer than AWS allows, Stacktape shortens it and adds a short hash. The
  stack works the same, but these names are harder to recognize in the AWS console.


### Deploying a stage

Pass the `--stage` flag to [`stacktape deploy`](/cli/deploy) to target a specific stage.

Deploy a development stage:

```bash
stacktape deploy --stage dev --region eu-west-1
```

Deploy production:

```bash
stacktape deploy --stage production --region eu-west-1
```

Each command creates or updates its own CloudFormation stack. Deleting a stage removes only that stage's resources and leaves other stages untouched.

## Production and non-production stages

Stacktape treats production stages differently in a few places: production error groups enter the incident queue, deleting a production stack needs a stronger Console permission, and [security findings](/cli/validate#security-findings-by-stage-purpose) are rated for production. A database open to the internet, for example, is `HIGH` in production and `LOW` in a dev stage.

A stage is production when `stackConfig.stageType` is `production`. Without that setting, the type you chose when you created the stage in the Stacktape Console decides. Otherwise Stacktape decides from the stage name: `prod`, `production`, `prd` and `live`, alone, as a segment (`prod-eu`, `client-a-prod`) or followed by a number (`prod2`), count as production, and names with a rehearsal marker (`pre-prod`, `prod-test`, `staging-live`) do not. `deploy` reads the Console's type; a plain `validate` does not contact the Console and uses the config and the name. Set `stageType` when your production stage has another name, such as `main`:

```typescript
export default defineConfig(({ stage }) => ({
  stackConfig: { stageType: stage === 'main' ? 'production' : 'non-production' },
  resources: {
    // ...
  }
}));
```

## Stage-aware configuration

The `defineConfig` callback receives `stage`, so you can branch with ordinary TypeScript conditionals, lookup objects, or helper functions.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  $Secret,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(({ stage }) => {
  const isProduction = stage === 'production';

  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: isProduction ? 'db.t4g.medium' : 'db.t4g.micro',
        multiAz: isProduction
      }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password-' + stage)
    }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    memory: isProduction ? 1024 : 256,
    timeout: isProduction ? 30 : 10,
    environment: {
      LOG_LEVEL: isProduction ? 'warn' : 'debug'
    },
    connectTo: [database]
  });

  return { resources: { database, api } };
});
```


Here, `production` gets a larger multi-AZ database, more Lambda memory, and `LOG_LEVEL` set to `warn`, while other stages stay on smaller, cheaper defaults. `$Secret('db-password-' + stage)` points each stage at its own secret (such as `db-password-dev` and `db-password-production`). See [Secrets](/configuration/secrets) for creating and managing secrets.

### Config callback parameters

The `defineConfig` callback receives `stage`, `region`, `projectName` (when declared or passed via `--project`/defaults), `command`, `awsProfile`, `cliArgs`, and `user` (when the command authenticates with the Stacktape Console). See [configuration files](/configuration/configuration-files) for the full `defineConfig` API.

### Using $Stage() in directives

In YAML configs or directive strings that resolve during config parsing, use the [`$Stage()` directive](/configuration/directives). In TypeScript configs, use the `stage` callback parameter directly.

## Common patterns

### Multi-tier environments

A common setup uses three tiers: `dev`, `staging`, and `production`. Put the per-tier sizing in a lookup object and fall back to `dev`:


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
export default defineConfig(({ stage }) => {
  const tiers: Record<
    string,
    { instanceSize: string; minInstances: number; maxInstances: number; multiAz: boolean }
  > = {
    dev: { instanceSize: 'db.t4g.micro', minInstances: 1, maxInstances: 1, multiAz: false },
    staging: { instanceSize: 'db.t4g.small', minInstances: 1, maxInstances: 3, multiAz: false },
    production: { instanceSize: 'db.t4g.medium', minInstances: 2, maxInstances: 10, multiAz: true }
  };
  const tier = tiers[stage] || tiers.dev;

  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: tier.instanceSize,
        multiAz: tier.multiAz
      }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password-' + stage)
    }
  });

  const app = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/app.ts' }),
    resources: { cpu: 0.5, memory: 1024 },
    scaling: { minInstances: tier.minInstances, maxInstances: tier.maxInstances },
    connectTo: [database]
  });

  return { resources: { database, app } };
});
```


The fallback `tiers[stage] || tiers.dev` means any unrecognized stage name (like `feat-xyz`) inherits the `dev`
tier. This keeps feature branch stages cheap by default.

### Feature branch stages

Create a temporary stage for any feature branch. Deploy it, test it, and delete it when the branch merges.

Deploy a feature branch stage:

```bash
stacktape deploy --stage feat-42 --region eu-west-1
```

Delete the stage after the branch merges:

```bash
stacktape delete --stage feat-42 --region eu-west-1
```

Feature branch stages are disposable: each gets its own database, API endpoint, and storage. Abbreviate long branch names so generated AWS resource names stay readable.

### Preview environments for pull requests

Stages work well for per-PR preview environments. See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) and [Stacks per git branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern) for setup.

## Conditional resources

Because `defineConfig` is plain TypeScript, you can add or omit resources per stage, such as skipping a database in ephemeral preview stages or adding a [web application firewall](/resources/security/web-application-firewall) only in production.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  RelationalDatabase,
  RdsEnginePostgres,
  WebAppFirewall,
  $Secret,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(({ stage }) => {
  const resources: Record<string, any> = {};

  resources.api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    memory: 512
  });

  if (!stage.startsWith('pr-')) {
    resources.database = new RelationalDatabase({
      engine: new RdsEnginePostgres({
        version: '16',
        primaryInstance: { instanceSize: 'db.t4g.micro' }
      }),
      credentials: {
        masterUserPassword: $Secret('db-password-' + stage)
      }
    });
  }

  if (stage === 'production') {
    resources.firewall = new WebAppFirewall({ scope: 'regional' });
  }

  return { resources };
});
```


In this example, PR preview stages skip the database entirely (the API could use an external or shared database
instead), and only production gets a WAF. This pattern keeps preview stages fast to deploy and cheap to run.

## Stage-specific secrets

Create a separate secret per stage (such as `db-password-dev` and `db-password-production`) with [`stacktape secret set`](/cli/secret-set), then reference it with [`$Secret`](/configuration/directives):

```bash
stacktape secret set --region eu-west-1
```

Run the command once per secret (see the [`secret set` CLI reference](/cli/secret-set) for flags), then interpolate `stage` in your config:


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(({ stage }) => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password-' + stage)
    }
  });

  return { resources: { database } };
});
```


With `stage === 'dev'`, the config passes `db-password-dev` to `$Secret`; with `stage === 'production'`, it passes `db-password-production`. Never share production secrets with development stages.
See [Secrets](/configuration/secrets) for the full guide.

## Stage-specific domains

Assign different [custom domains](/resources/networking/custom-domains) per stage to give each environment a clean URL.
Production uses the apex domain; other stages use subdomains.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(({ stage }) => {
  const gateway = new HttpApiGateway({
    customDomains:
      stage === 'production'
        ? [{ domainName: 'api.example.com' }]
        : [{ domainName: stage + '.api.example.com' }]
  });

  return { resources: { gateway } };
});
```


This produces:

| Stage | Domain |
|---|---|
| `production` | `api.example.com` |
| `staging` | `staging.api.example.com` |
| `dev` | `dev.api.example.com` |

Custom domains are managed separately. See [custom domains](/resources/networking/custom-domains) and [`stacktape domain add`](/cli/domain-add) for setup.

## Sharing resources across stages

To share a database between projects, deploy it in its own project and export its hostname.
The example below uses one shared database per stage. To share it across stages too, reference the same source stack name from each stage.


## Project Structure

- `my-platform`
  - `shared-infra`
    - `stacktape.ts`: Database, shared cache
  - `api`
    - `stacktape.ts`: References shared-infra outputs
  - `web`
    - `stacktape.ts`: References shared-infra outputs


Deploy the `shared-infra` project first. Export only the hostname so the database password stays out of CloudFormation outputs.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $ResourceParam, $Secret } from 'stacktape';
export default defineConfig({ projectName: 'shared-infra' }, ({ stage }) => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    credentials: {
      masterUserPassword: $Secret('shared-db-password-' + stage)
    }
  });

  return {
    resources: { database },
    stackConfig: {
      outputs: [{ name: 'DatabaseHost', value: $ResourceParam('database', 'host'), export: true }]
    }
  };
});
```


A consuming project reads exported values from the shared stack using `$CfStackOutput` (CloudFormation `ImportValue`) or `$StackOutput` (CLI-time lookup). The shared stack must already be deployed and export the output via `stackConfig.outputs` with `export: true`. See [directives](/configuration/directives) for cross-stack reference rules.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  $CfStackOutput,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(({ stage }) => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    environment: {
      DATABASE_HOST: $CfStackOutput('shared-infra-' + stage, 'DatabaseHost')
    }
  });

  return { resources: { api } };
});
```


This gives the function a hostname. Supply credentials separately with [`$Secret`](/configuration/secrets) and configure [network access](/configuration/connecting-resources) to the database. Importing an output doesn't open security group rules.

## Setting defaults

If you always deploy to the same stage and region during development, use [`stacktape defaults set`](/cli/defaults-configure) to set default values for stage and region. See the [CLI reference](/cli/defaults-configure) for details.

```bash
stacktape defaults set
```

Once configured, you can deploy without passing `--stage` and `--region`:

```bash cli-check=defaults:region,stage
stacktape deploy
```

Override the defaults when deploying to a different stage:

```bash
stacktape deploy --stage production --region us-east-1
```

## Managing deployed stages

### Listing stacks

Use [`stacktape stack list`](/cli/info-stacks) to list deployed stacks in a region. See the [CLI reference](/cli/info-stacks) for available options.

```bash
stacktape stack list --region eu-west-1
```

### Deleting a stage

Use [`stacktape delete`](/cli/delete) to delete a stage's stack.

```bash
stacktape delete --stage feat-42 --region eu-west-1
```

Deletion removes the stage's CloudFormation stack. Other stages remain completely unaffected.


> **Warning:** `stacktape deploy` refuses to deploy over a stack created by [`stacktape dev`](/local-development/dev-mode-overview), even after the dev session stops. Use a separate stage name for deployed stacks, or delete the dev stack first with [`stacktape delete`](/cli/delete).


## Best practices

**Use consistent stage names.** Standardizing on `dev`, `staging`, and `production` across projects keeps CI/CD rules and stage-scoped secret names (`db-password-${stage}`) predictable.

**Keep dev stages small.** Use the smallest instance sizes and minimum scaling in development; a tier lookup object with a `dev` fallback keeps ad-hoc and branch stages cheap automatically.

**Keep staging close to production.** Use the same engine versions and topology in `staging` so config and migration issues show up before production.

**Separate secrets per stage.** Never reuse production credentials in development or preview stages.

**Delete temporary stages.** Feature-branch and PR stages keep billing until deleted. Automate teardown on PR close (see [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) and [Stacks per git branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern)) or run [`stacktape delete`](/cli/delete).

**Turn on production safeguards.** Enable multi-AZ for databases, `deletionProtection: true`, `deploymentConfig.terminationProtection: true`, [WAF](/resources/security/web-application-firewall), [alarms](/observability/alarms), and [budgets](/managing-costs/budgets) on production stages.

## FAQ

### How do I access the stage name in my config?

Destructure `stage` from the `defineConfig(({ stage }) => ...)` callback and use normal TypeScript conditionals or lookup tables. In YAML configs or directive strings, use [`$Stage()`](/configuration/directives).

### Can I include resources only in certain stages?

Yes. The `defineConfig` callback returns a plain object, so you can conditionally add keys to `resources` (for example, omitting a database on `pr-*` stages or adding a WAF only on `production`). Omitted resources are not created for that stage.

### Are stages fully isolated from each other?

Each stage creates its own CloudFormation stack with separate databases, functions, and buckets, and shares no data unless you wire it explicitly (for example via `$StackOutput` or `$CfStackOutput`). New non-production stages that need a VPC and support shared networking share one VPC per AWS account and region by default. Because IAM credentials with account-wide permissions can reach every stage in an AWS account, use a separate AWS account when you need hard isolation for production.

### What happens when I deploy to an existing stage?

Deploying to an existing stage updates its CloudFormation stack in place: CloudFormation diffs the template and applies only what changed (or Stacktape updates changed code directly on a fast deploy). Deleting a stage removes only that stack and leaves other stages untouched.

### Can different stages use different AWS regions?

Yes. Region is independent of stage, so you can deploy `dev` to `eu-west-1` and `production` to `us-east-1`. Create each stage's Secrets Manager secrets in its target region.

### How do I keep development costs low across stages?

Size instances and scaling down for non-production stages using a tier lookup, skip unneeded resources in `pr-*` stages, share a single dev database across services, or configure [sleeping stages](/managing-costs/sleeping-stages) so idle dev and preview stages scale down automatically.
