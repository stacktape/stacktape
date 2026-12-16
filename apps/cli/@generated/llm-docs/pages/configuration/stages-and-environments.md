# Stages and Environments

A stage is a named deployment of your project, such as `dev`, `staging`, or `production`. Each stage deploys as its own AWS CloudFormation stack (`{projectName}-{stage}`), so one `stacktape.ts` can deploy small dev resources, a staging environment, and a redundant production stack without duplicating config files.

## Managing stages

In the Stacktape Console, open your project under **Projects**. Your stages appear as tabs across the top of the project with a live status dot on each.

- **Create and deploy a stage**: click **New stage**, enter a stage name, choose an AWS account and region, and deploy a commit from your connected Git repository (or run the prefilled CLI command).
- **Redeploy an existing stage**: open the stage and click **Deploy stage**.
- **Delete a stage**: open the stage's **Settings** tab and click **Delete stage** (removes only that stage's stack; other stages are untouched).

From the CLI:

```bash
# Deploy a stage
stacktape deploy --stage dev --region eu-west-1

# List deployed stacks in a region
stacktape stack list --region eu-west-1

# Delete a stage
stacktape delete --stage feat-42 --region eu-west-1
```

### Stage name constraints

Stage names must be at least 2 characters long using only lowercase letters, numbers, and hyphens (`dev`, `staging`, `production`, `pr-42`, `dev-john`). `{projectName}-{stage}` must be 128 characters or fewer. Keep stage names short: when a generated AWS resource name exceeds AWS limits, Stacktape shortens it and appends a hash.


> **Warning:** `stacktape deploy` refuses to deploy over a stack created by [`stacktape dev`](/local-development/dev-mode-overview), even after the dev session stops. Use a separate stage name for deployed stacks, or delete the dev stack first.


## Production and non-production stages

Stacktape treats production stages differently:

- Production error groups open [incidents](/observability/incidents).
- Deleting a production stage in the Console requires an Owner or Admin role.
- [Security findings](/cli/validate#security-findings-by-stage-purpose) are rated for production (for example, a public database is `HIGH` in production and `LOW` in dev).
- New non-production stages that need a VPC share one VPC per AWS account and region by default, while production stages get their own.

A stage counts as production when `stackConfig.stageType` is `production`. Without it, the stage type recorded in the Console decides; otherwise the stage name decides (`prod`, `production`, `prd`, and `live`, alone, as a segment like `prod-eu`, or with a number like `prod2`, count as production, while rehearsal names like `pre-prod`, `prod-test`, and `staging-live` do not). `deploy` reads the Console's stage type; plain `validate` uses only the config and stage name. Set `stageType` explicitly if your production stage uses another name like `main`:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(({ stage }) => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' })
  });

  return {
    stackConfig: { stageType: stage === 'main' ? 'production' : 'non-production' },
    resources: {
      api
    }
  };
});
```


## Stage-aware configuration

In TypeScript, the `defineConfig` callback receives `stage` and `isProd`. `isProd` is `true` when the stage name counts as production. In YAML, use [`$Stage()`](/configuration/directives#stage), [`$IsProd()`](/configuration/directives#isprod), and [`$IfProd(production, otherwise)`](/configuration/directives#ifprod).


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
export default defineConfig(({ stage, isProd }) => {
  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: isProd ? 'db.t4g.medium' : 'db.t4g.micro',
        multiAz: isProd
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
    memory: isProd ? 1024 : 256,
    timeout: isProd ? 30 : 10,
    environment: {
      LOG_LEVEL: isProd ? 'warn' : 'debug'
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


## Common patterns

### Multi-tier environments

Put per-tier sizing in a lookup object and fall back to `dev` so ad-hoc and branch stages stay cheap by default:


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
export default defineConfig(({ stage, isProd }) => {
  const tiers: Record<
    string,
    { instanceSize: string; minInstances: number; maxInstances: number; multiAz: boolean }
  > = {
    dev: { instanceSize: 'db.t4g.micro', minInstances: 1, maxInstances: 1, multiAz: false },
    staging: { instanceSize: 'db.t4g.small', minInstances: 1, maxInstances: 3, multiAz: false },
    production: { instanceSize: 'db.t4g.medium', minInstances: 2, maxInstances: 10, multiAz: true }
  };
  const tier = isProd ? tiers.production : tiers[stage] || tiers.dev;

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

  return {
    resources: {
      database,
      app
    }
  };
});
```


With these tiers, `production` costs about four times as much as `dev` before it serves any traffic, mostly because its database is larger and runs in two zones:


### Feature branch and PR preview stages

Deploy a disposable stage for any feature branch (`stacktape deploy --stage feat-42 --region eu-west-1`) and delete it when the branch merges so idle resources stop billing. For automated per-PR preview stages that delete when a PR closes, see [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) and [Stacks per git branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern).

### Conditional resources

Add or omit resources per stage, for example skipping a database on `pr-*` preview stages and adding a [WAF](/resources/security/web-application-firewall) only in production:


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
export default defineConfig(({ stage, isProd }) => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/api.ts' }),
    memory: 512
  });

  const database = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    }),
    credentials: {
      masterUserPassword: $Secret('db-password-' + stage)
    }
  });

  const firewall = new WebAppFirewall({ scope: 'regional' });
  const isPreview = stage.startsWith('pr-');

  return {
    resources: {
      api,
      ...(!isPreview && { database }),
      ...(isProd && { firewall })
    }
  };
});
```


## Stage-specific secrets

Create a separate secret per stage (never share production credentials with dev or preview stages). In the Console, go to **Configuration → Secrets**, pick the AWS account and region, and click **New secret**. From the CLI:

```bash
stacktape secret set --region eu-west-1
```

Then interpolate `stage` in [`$Secret`](/configuration/secrets):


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

  return {
    resources: {
      database
    }
  };
});
```


## Stage-specific domains

Add your domain once in the Console under **Configuration → Domains** (**Add domain**), or with [`stacktape domain add`](/cli/domain-add). Then assign the apex domain to `production` and subdomains to other stages:


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(({ stage, isProd }) => {
  const gateway = new HttpApiGateway({
    customDomains: [{ domainName: isProd ? 'api.example.com' : stage + '.api.example.com' }]
  });

  return {
    resources: {
      gateway
    }
  };
});
```


| Stage | Domain |
|---|---|
| `production` | `api.example.com` |
| `staging` | `staging.api.example.com` |
| `dev` | `dev.api.example.com` |

See [Custom domains](/resources/networking/custom-domains) for DNS and certificate details.

## Sharing resources across stages

To share a database across projects, deploy it in its own project and export only the hostname (never export passwords in CloudFormation outputs). This layout uses one shared database per stage; to share across stages too, point every stage at the same stack name.


## Project Structure

- `my-platform`
  - `shared-infra`
    - `stacktape.ts`: Database, shared cache
  - `api`
    - `stacktape.ts`: References shared-infra outputs
  - `web`
    - `stacktape.ts`: References shared-infra outputs


Deploy `shared-infra` first:


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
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
    resources: {
      database
    },
    stackConfig: {
      outputs: [{ name: 'DatabaseHost', value: database.host, export: true }]
    }
  };
});
```


Then import the output in consuming projects with `$CfStackOutput` (CloudFormation `ImportValue`) or `$StackOutput` (CLI-time lookup). Supply credentials via [`$Secret`](/configuration/secrets) and configure [network access](/configuration/connecting-resources) separately, because importing an output doesn't open security group rules.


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

  return {
    resources: {
      api
    }
  };
});
```


## Setting CLI defaults

Save a default stage and region for local CLI commands with [`stacktape defaults set`](/cli/defaults-configure):

```bash
stacktape defaults set
```

Then deploy without repeating flags, or override them when needed:

```bash cli-check=defaults:region,stage
stacktape deploy
```

```bash
stacktape deploy --stage production --region us-east-1
```

## Production checklist

- Enable `multiAz: true` and `deletionProtection: true` on production databases.
- Set `deploymentConfig.terminationProtection: true` on production stacks.
- Keep `staging` on the same engine versions and topology as `production`.
- Turn on [alarms](/observability/alarms), [budgets](/managing-costs/budgets), and [sleeping stages](/managing-costs/sleeping-stages) for idle dev stages.

## FAQ

### Are stages fully isolated from each other?

Each stage creates its own CloudFormation stack with separate databases, functions, and buckets, sharing no data unless you wire it explicitly (for example via `$StackOutput` or `$CfStackOutput`). New non-production stages that need a VPC share one VPC per AWS account and region by default; use a separate connected AWS account when you need hard IAM and billing isolation for production.

### What happens when I deploy to an existing stage?

Stacktape updates its CloudFormation stack in place (applying only what changed) or updates changed code directly on a fast deploy. Deleting a stage removes only that stack and leaves other stages untouched.

### Can different stages use different AWS regions?

Yes. Region is independent of stage, so `dev` can run in `eu-west-1` and `production` in `us-east-1`. Create each stage's secrets in its target region.

### How do I keep development costs low across stages?

Use a tier lookup with a small `dev` fallback, omit heavy resources on `pr-*` stages, and turn on [sleeping stages](/managing-costs/sleeping-stages) so idle dev and preview stages scale down automatically.
