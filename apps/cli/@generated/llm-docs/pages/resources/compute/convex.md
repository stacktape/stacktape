# Convex

The `Convex` resource deploys a self-hosted [Convex](https://www.convex.dev) backend in your AWS account: the Rust reactive database server on ECS Fargate (or EC2), an RDS PostgreSQL database, five internal S3 buckets, an Application Load Balancer for HTTPS and WebSocket traffic, and an optional admin dashboard. By default, after deployment Stacktape pushes your Convex functions to the running backend automatically.

The default configuration (single-AZ `db.t4g.micro` Postgres, 0.5 vCPU / 1 GB Fargate backend, 0.25 vCPU / 512 MB dashboard, ALB, S3) costs roughly **$45–65/month idle**.

Without the Stacktape Console, you must set `customDomains` for `cloud` and `site` (plus `dashboard` unless `dashboard.enabled` is `false`). Otherwise the deploy stops with `CONFIG_NEEDS_CONSOLE`, because the default `*.stacktape-app.com` domain requires the Console.

## When to use

Self-hosted Convex makes sense when you want Convex's reactive queries, transactional mutations, and file storage on your own AWS account:

- **Data residency or compliance:** your data must stay in a specific AWS region or account you control.
- **Predictable infrastructure costs:** you prefer fixed Fargate and RDS pricing over usage-based Convex Cloud billing at scale.
- **Internal or restricted environments:** a third-party SaaS backend isn't allowed.
- **Unified AWS observability:** CloudWatch logs, metrics, and [alarms](/observability/alarms) live alongside the rest of your Stacktape stack.

## When NOT to use

- **You don't need Convex's reactive model.** A [Lambda function](/resources/compute/lambda-function) or [web service](/resources/compute/web-service) with a [relational database](/resources/databases/relational-database) or [DynamoDB](/resources/databases/dynamodb) may be simpler for standard REST or GraphQL APIs.
- **Managed Convex Cloud already fits.** Convex Cloud handles upgrades, backups, and operations for you and includes a free tier.
- **You need horizontal backend scaling.** Open-source Convex is single-process and cannot run multiple backend replicas against one database. If you outgrow a single backend, consider managed Convex Cloud.
- **You want near-zero idle cost in dev/staging.** A deployed Convex stage keeps billing even when idle. Consider Convex Cloud's free tier for development.

## Basic example

With the Console connected, only `appDirectory` is required. Point it to the directory containing your Convex functions. Stacktape warns if `schema.ts` is missing, but schema-less apps are valid. `backend.resources` defaults to `{ cpu: 0.5, memory: 1024 }` and `dashboard.resources` defaults to `{ cpu: 0.25, memory: 512 }`, shown explicitly below:


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: {
        cpu: 0.5,
        memory: 1024
      }
    },
    dashboard: {
      resources: {
        cpu: 0.25,
        memory: 512
      }
    }
  });

  return {
    resources: { myConvex }
  };
});
```


With the dashboard enabled (the default), this provisions the backend container on ECS Fargate, a single-AZ RDS PostgreSQL 16 instance (`db.t4g.micro`), five S3 buckets, an Application Load Balancer, and the admin dashboard. Set `dashboard.enabled: false` to omit the dashboard container.

Once the backend is healthy, Stacktape runs `npx convex deploy --codegen disable --typecheck try` to push your functions from `appDirectory`. Stacktape manages the admin key in AWS Secrets Manager and enables ECS Exec on the backend container so it can generate the key after startup.

## Examples

### Production with custom domains

A production setup with [custom domains](/resources/networking/custom-domains), deletion protection, S3 versioning, 7-day database backups, and IP-restricted dashboard access:


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: {
        cpu: 2,
        memory: 4096
      }
    },
    dashboard: {
      resources: {
        cpu: 0.25,
        memory: 512
      },
      allowedIpRanges: ['203.0.113.0/24']
    },
    customDomains: {
      cloud: { domainName: 'api.myapp.com' },
      site: { domainName: 'webhooks.myapp.com' },
      dashboard: { domainName: 'convex-admin.myapp.com' }
    },
    deletionProtection: true,
    storage: {
      versioning: true
    },
    database: {
      automatedBackupRetentionDays: 7
    }
  });

  return {
    resources: { myConvex }
  };
});
```


`cloud` is where frontend clients connect via `convex-js`. `site` serves your `httpAction()` routes (webhooks, OAuth callbacks). `dashboard` serves the admin UI and is required in `customDomains` whenever `dashboard.enabled` isn't `false` (and rejected if `dashboard.enabled` is `false`). `deletionProtection: true` turns on RDS deletion protection and sets `Retain` policies on all five S3 buckets.

### Passing the Convex URL to other workloads

Pass the Convex cloud origin URL to another workload with `$ResourceParam('myConvex', 'url')`:


Example (TypeScript):

```typescript
import { defineConfig, Convex, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: {
        cpu: 1,
        memory: 2048
      }
    },
    dashboard: {
      resources: {
        cpu: 0.25,
        memory: 512
      }
    }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    environment: {
      CONVEX_URL: "$ResourceParam('myConvex', 'url')"
    }
  });

  return {
    resources: { myConvex, api }
  };
});
```


The same `$ResourceParam('myConvex', 'url')` [directive](/configuration/directives) works in [Next.js](/resources/frontend/nextjs), [Astro](/resources/frontend/astro), and any other resource's `environment`.

## Functions deployment

After infrastructure is healthy, Stacktape runs `npx convex deploy --codegen disable --typecheck try` from the project directory, with `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` injected into the environment. Use `functionsDeployment` to customize or disable this step:


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: { cpu: 1, memory: 2048 }
    },
    dashboard: {
      resources: { cpu: 0.25, memory: 512 }
    },
    functionsDeployment: {
      command: 'pnpm convex deploy --codegen disable'
    }
  });

  return {
    resources: { myConvex }
  };
});
```


If `appDirectory` ends in `/convex` or is `convex`, Stacktape runs the command from its parent directory. Otherwise it runs from `appDirectory` itself. Set `workingDirectory` to override this, `command` to use another package manager, or `enabled: false` to deploy functions separately.

## What gets provisioned

A single `Convex` resource creates these nested AWS resources:

| Component | AWS service | Purpose |
|---|---|---|
| Backend | ECS Fargate (or EC2) task | Single-process Rust `convex-backend` serving queries, mutations, subscriptions, and file operations |
| Dashboard (optional) | ECS Fargate (or EC2) task | Stateless Next.js admin UI (data browser, logs, REPL, env vars, snapshots) |
| Database | RDS PostgreSQL | Persistent transactional store (default: single-AZ `db.t4g.micro`, PostgreSQL 16) |
| 5 S3 buckets | S3 | Internal storage for `modules`, `files`, `search`, `exports`, and `snapshot_imports` |
| Load balancer | Application Load Balancer | Routes HTTPS and WebSocket traffic to `cloud` (3210), `site` (3211), and, when enabled, `dashboard` (6791) |

## Backend

The backend container runs `convex-backend`. Container logs go to CloudWatch and can be read with [`stacktape logs`](/cli/logs).

### Compute resources

`backend.resources` defaults to `{ cpu: 0.5, memory: 1024 }`, which works for development but is undersized for production traffic. `cpu` and `memory` (in MB) follow AWS Fargate's allowed combinations:


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: {
        cpu: 2,
        memory: 4096
      }
    },
    dashboard: {
      resources: { cpu: 0.25, memory: 512 }
    }
  });

  return {
    resources: { myConvex }
  };
});
```


Use these sizes as starting points and test with your own queries and subscription counts.

| Use case | CPU | Memory | Notes |
|---|---|---|---|
| Dev / hobby | 0.5 vCPU | 1024 MB | A few dozen concurrent users |
| Production baseline | 1 vCPU | 2048 MB | Hundreds of concurrent reactive subscribers |
| Heavier production | 2 vCPU | 4096 MB | Thousands of subscribers, vector search |
| Large-scale | 4 vCPU | 8192 MB | Larger single-process workloads |

### Single-process constraint

Open-source Convex is single-process. Running two backend instances against the same PostgreSQL database corrupts MVCC transaction validation and breaks reactive query invalidation, so Stacktape locks backend scaling to `minInstances: 1, maxInstances: 1`.

Scale vertically by raising `cpu` and `memory` (or moving to a larger EC2 instance).

### Fargate vs EC2

By default, backend and dashboard tasks run on Fargate using `cpu` and `memory`. To run on EC2 instead, set `instanceTypes` (CPU and memory then come from the instance type):


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: {
        instanceTypes: ['c6g.large'],
        enableWarmPool: true
      }
    },
    dashboard: {
      resources: { cpu: 0.25, memory: 512 }
    }
  });

  return {
    resources: { myConvex }
  };
});
```


`enableWarmPool: true` keeps a pre-initialized instance ready for faster replacements (requires a single entry in `instanceTypes`). Stick with Fargate unless your container size makes EC2 savings worthwhile.

### Backend image

Stacktape pins a tested `ghcr.io/get-convex/convex-backend` digest by default. Set `backend.image` only when testing a specific release or rolling back.


> **Warning:** Upgrading the Convex backend image can trigger internal data migrations. Test image upgrades on a staging stage before applying them to production.


## Dashboard

The admin dashboard is a stateless Next.js container enabled by default. It gives you a data browser, log viewer, function REPL, environment variable editor, and snapshot export/import UI.

### Dashboard resources

Defaults to `{ cpu: 0.25, memory: 512 }`, which is enough for almost every team:


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: { cpu: 1, memory: 2048 }
    },
    dashboard: {
      resources: {
        cpu: 0.25,
        memory: 512
      }
    }
  });

  return {
    resources: { myConvex }
  };
});
```


### Restricting dashboard access

The dashboard has no built-in user login; the admin key you paste on login is its only barrier. Without `dashboard.allowedIpRanges`, the dashboard is internet-reachable (Stacktape prints a warning during deploy). Restrict it to office or VPN CIDRs in production:


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: { cpu: 1, memory: 2048 }
    },
    dashboard: {
      resources: { cpu: 0.25, memory: 512 },
      allowedIpRanges: ['203.0.113.0/24', '198.51.100.42/32']
    }
  });

  return {
    resources: { myConvex }
  };
});
```


### Disabling the dashboard

Set `dashboard.enabled: false` to omit the dashboard container and manage the deployment through the `npx convex` CLI instead. When disabled, omit `customDomains.dashboard` (validation rejects it if present).


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: { cpu: 1, memory: 2048 }
    },
    dashboard: {
      enabled: false
    }
  });

  return {
    resources: { myConvex }
  };
});
```


### Dashboard image

Stacktape pins a tested `ghcr.io/get-convex/convex-dashboard` digest by default. Set `dashboard.image` only when pinning or testing a specific version.

## Database

Stacktape provisions a dedicated single-AZ RDS PostgreSQL 16 instance (`db.t4g.micro`, ~$13/month) with 1-day automated backup retention and `scoping-workloads-in-vpc` accessibility, which grants the backend access through the VPC. You cannot point Convex at an existing external PostgreSQL server because Convex expects exclusive ownership of its database instance.

### Engine options

`database.engine` accepts `RdsEngine`, `AuroraServerlessV2Engine`, or `AuroraEngine` (must be PostgreSQL 13 or later; see [relational database](/resources/databases/relational-database)):

| Engine | Best for | Idle cost context |
|---|---|---|
| **RDS PostgreSQL** (default) | Predictable workloads, lowest idle cost | ~$13/month for `db.t4g.micro` |
| **Aurora Serverless v2** | Highly variable traffic, auto-scales ACU | Higher idle cost than `db.t4g.micro` due to minimum ACU billing |
| **Aurora** (provisioned) | Multi-AZ failover and high availability | Fixed instance pricing |

### Other database overrides

- **`automatedBackupRetentionDays`:** days to keep automated daily backups (0–35, default `1`).
- **`preferredMaintenanceWindow`:** UTC window for RDS maintenance (for example `Sun:02:00-Sun:04:00`).
- **`logging`:** enable PostgreSQL connection, slow-query, or error logs.
- **`accessibility`:** `accessibilityMode` defaults to `'scoping-workloads-in-vpc'`. Avoid `'internet'`; use the dashboard or `npx convex export` for data access.

## Storage

Convex uses five internal S3 buckets (`modules`, `files`, `search`, `exports`, and `snapshot_imports`). The `storage` property applies shared settings to all five at once (per-bucket overrides aren't exposed). By default, all five buckets are private, encrypted at rest (`encryption: true`), and have `versioning: false`.


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: { cpu: 1, memory: 2048 }
    },
    dashboard: {
      resources: { cpu: 0.25, memory: 512 }
    },
    storage: {
      versioning: true
    }
  });

  return {
    resources: { myConvex }
  };
});
```


Enable `versioning: true` in production to keep prior versions of overwritten or deleted objects (at extra storage cost). `lifecycleRules` applies expiration, non-current-version expiration, storage-class transition, or abort-multipart-upload rules across all five buckets.

## Custom domains

With the dashboard enabled, Convex exposes three HTTPS origins. Without `customDomains`, Stacktape serves them on separate ports of a `*.stacktape-app.com` domain. This requires the Stacktape Console. Without the Console, omitting `customDomains` stops deployment with `CONFIG_NEEDS_CONSOLE`.

| Origin | Default port | Purpose | Example domain |
|---|---|---|---|
| **cloud** | 3210 | API and WebSocket endpoint for `convex-js` clients | `api.myapp.com` |
| **site** | 3211 | User-defined `httpAction()` routes (webhooks, OAuth callbacks) | `webhooks.myapp.com` |
| **dashboard** | 6791 | Admin dashboard UI | `convex-admin.myapp.com` |

When you set `customDomains`, both `cloud` and `site` are required, plus `dashboard` whenever `dashboard.enabled` isn't `false`.

By default, Stacktape uses a Route 53 hosted zone in your account to create DNS records and validate TLS certificates. For [external DNS](/resources/networking/custom-domains#external-dns), set both `disableDnsRecordCreation: true` and `customCertificateArn`, then point the hostnames at the load balancer.

## Deletion protection

Set `deletionProtection: true` (default `false`) in production to turn on RDS deletion protection and set `Retain` policies on all five S3 buckets. To delete a protected stack later, set `deletionProtection: false`, redeploy, and then delete.

## Alarms

`Convex` accepts `ApplicationLoadBalancerAlarm` and `RelationalDatabaseAlarm` [alarm](/observability/alarms) triggers (routing database alarms to the RDS instance and ALB alarms to the load balancer). `disabledGlobalAlarms` excludes [named legacy Console rules](/observability/alarms#migrating-legacy-console-alarm-rules) during migration.

## Dev mode

[`stacktape dev`](/local-development/dev-mode-overview) can provision AWS resources for Convex, including the load balancer and S3 buckets. It doesn't start a local Convex backend in Docker.

The CLI accepts `dev.remote: true` in the configuration below, but it doesn't use this flag to select an existing Convex deployment. To test against a running backend, deploy a separate development stage and [pass its URL to your app](#passing-the-convex-url-to-other-workloads).


Example (TypeScript):

```typescript
import { defineConfig, Convex } from 'stacktape';
export default defineConfig(() => {
  const myConvex = new Convex({
    appDirectory: './convex',
    backend: {
      resources: { cpu: 1, memory: 2048 }
    },
    dashboard: {
      resources: { cpu: 0.25, memory: 512 }
    },
    dev: {
      remote: true
    }
  });

  return {
    resources: { myConvex }
  };
});
```


## Referencing parameters

Use [`$ResourceParam()`](/configuration/directives) to read the Convex URLs. `url` is the cloud origin for `ConvexProvider`. After deployment, Stacktape writes `adminKey` and `instanceSecret` to encrypted Systems Manager parameters. Keep both out of client-side code.


## Referenceable Parameters: `convex`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Cloud origin (CONVEX_CLOUD_ORIGIN) used by frontend clients. | `$ResourceParam("<<resource-name>>", "url")` |
| `siteUrl` | HTTP-actions origin (CONVEX_SITE_ORIGIN) where httpAction() routes live. | `$ResourceParam("<<resource-name>>", "siteUrl")` |
| `dashboardUrl` | Admin dashboard URL. Only available when the dashboard is enabled. | `$ResourceParam("<<resource-name>>", "dashboardUrl")` |
| `adminKey` | Sensitive root credentials for the deployment, resolved from AWS Secrets Manager. Reference explicitly with $ResourceParam; never auto-injected by connectTo. | `$ResourceParam("<<resource-name>>", "adminKey")` |
| `instanceSecret` | Sensitive boot secret stored in AWS Secrets Manager. Almost never needed by user code. | `$ResourceParam("<<resource-name>>", "instanceSecret")` |


## API Reference


### Definition: `ConvexProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/convex` with definition name `ConvexProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `appDirectory` | yes | `string` | - |
| `alarms` | no | `Array<ApplicationLoadBalancerAlarm \| RelationalDatabaseAlarm>` | - |
| `backend` | no | `ConvexBackendConfig` | - |
| `customDomains` | no | `ConvexCustomDomains` | - |
| `dashboard` | no | `ConvexDashboardConfig` | - |
| `database` | no | `ConvexDatabaseConfig` | - |
| `deletionProtection` | no | `boolean` | `false` |
| `dev` | no | `DevModeConfig` | - |
| `disabledGlobalAlarms` | no | `Array<string>` | - |
| `functionsDeployment` | no | `ConvexFunctionsDeploymentConfig` | - |
| `storage` | no | `ConvexStorageConfig` | - |


## FAQ

### How much does a self-hosted Convex deployment cost on AWS?

Roughly $45–65/month idle for the default setup: the Application Load Balancer, RDS PostgreSQL `db.t4g.micro` (~$13/month), and Fargate compute for the backend and dashboard. Larger backend containers and RDS instances scale up from there.

### Self-hosted Convex vs managed Convex Cloud — when should I self-host?

Self-host when you need AWS data residency, compliance ownership, predictable fixed compute pricing at scale, or no external SaaS dependency. Otherwise Convex Cloud is simpler to operate and offers a free tier.

### Can I scale the Convex backend horizontally?

No. Open-source Convex is single-process, and running multiple replicas against one PostgreSQL database corrupts transaction validation and reactive subscriptions. Scale vertically with `backend.resources`.

### How do I restrict access to the Convex dashboard?

Set `dashboard.allowedIpRanges` to your office or VPN CIDR blocks and serve the dashboard over HTTPS on a [custom domain](/resources/networking/custom-domains), since the admin key is its only built-in login barrier. Or disable it completely with `dashboard.enabled: false` and use the `npx convex` CLI.

### How do I back up my Convex data?

RDS automated daily backups are enabled with 1-day retention by default; raise `database.automatedBackupRetentionDays` (up to 35) for production. Use `npx convex export` for portable application snapshots and `storage.versioning: true` for S3 object recovery.

### Can I point Convex at my existing PostgreSQL database?

No. Convex requires exclusive ownership of its PostgreSQL instance, so Stacktape provisions a dedicated database inside the resource. You can switch `database.engine` between RDS PostgreSQL (default), Aurora Serverless v2, and provisioned Aurora (PostgreSQL 13+).

### Does dev mode run against my deployed AWS backend or locally?

The CLI doesn't run a local Convex backend. `stacktape dev` can still incur AWS charges. To use an existing backend, configure your app with that deployment's [cloud URL](#passing-the-convex-url-to-other-workloads).
