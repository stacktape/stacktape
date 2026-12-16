# Convex

The `Convex` resource deploys a self-hosted [Convex](https://www.convex.dev) backend in your AWS account: the single-process Rust server on ECS Fargate (or EC2), a dedicated RDS PostgreSQL database, five internal S3 buckets, an Application Load Balancer for HTTPS/WebSockets, and an optional admin dashboard. After infrastructure deploys, Stacktape pushes your Convex functions automatically.

The default configuration (single-AZ `db.t4g.micro` Postgres, 0.5 vCPU / 1 GB Fargate backend, 0.25 vCPU / 512 MB dashboard, ALB, S3) costs about **$78/month** without traffic in `eu-west-1`.


> Picture: Your app and webhooks reach one load balancer. It sends ports 3210, for queries and WebSockets, and 3211, for HTTP actions, to the backend container, and port 6791 to the dashboard. The backend keeps its data in a Postgres database of its own and in five S3 buckets.


## When to use

- **Use self-hosted Convex** when you want Convex's reactive queries and transactions with AWS data residency, predictable Fargate/RDS pricing, or unified AWS observability alongside the rest of your stack.
- **Skip it** if you don't need reactive subscriptions (use [Lambda](/resources/compute/lambda-function) or a [web service](/resources/compute/web-service) + [RDS](/resources/databases/relational-database)), if managed Convex Cloud's free tier or multi-process scaling fits better, or if you need near-zero idle cost in dev/staging.

## Basic example

Only `appDirectory` is required (Stacktape warns if `schema.ts` is missing, though schema-less apps work). `backend.resources` defaults to `{ cpu: 0.5, memory: 1024 }` and `dashboard.resources` defaults to `{ cpu: 0.25, memory: 512 }`:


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
    resources: {
      myConvex
    }
  };
});
```


Once healthy, Stacktape generates the admin key via ECS Exec, stores it in AWS Secrets Manager, and runs `npx convex deploy --codegen disable --typecheck try` from your project. Set `dashboard.enabled: false` to omit the dashboard container.

## Examples

### Production with custom domains

Production setup with [custom domains](/resources/networking/custom-domains), deletion protection, S3 versioning, 7-day RDS backups, and IP-restricted dashboard access:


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
    resources: {
      myConvex
    }
  };
});
```


`cloud` serves `convex-js` clients, `site` serves `httpAction()` routes, and `dashboard` serves the admin UI (required in `customDomains` when enabled, rejected when `dashboard.enabled: false`). `deletionProtection: true` enables RDS deletion protection and sets `Retain` on all five S3 buckets.

### Passing the Convex URL to other workloads

Pass the cloud origin URL to any Lambda, [Next.js](/resources/frontend/nextjs), or [Astro](/resources/frontend/astro) resource via `myConvex.url`:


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
      CONVEX_URL: myConvex.url
    }
  });

  return {
    resources: {
      myConvex,
      api
    }
  };
});
```


## Functions deployment

Stacktape runs `npx convex deploy --codegen disable --typecheck try` with `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` injected. If `appDirectory` is `convex` or ends in `/convex`, it runs from the parent directory; otherwise from `appDirectory`. Customize with `command`, `workingDirectory`, or `enabled: false`:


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
    resources: {
      myConvex
    }
  };
});
```


## What gets provisioned

| Component | AWS service | Purpose |
|---|---|---|
| Backend | ECS Fargate (or EC2) task | Single-process Rust `convex-backend` serving queries, mutations, subscriptions, and files |
| Dashboard (optional) | ECS Fargate (or EC2) task | Stateless Next.js admin UI (data browser, logs, REPL, env vars, snapshots) |
| Database | RDS PostgreSQL | Dedicated transactional store (default: single-AZ `db.t4g.micro`, PostgreSQL 16) |
| 5 S3 buckets | S3 | Internal storage for `modules`, `files`, `search`, `exports`, `snapshot_imports` |
| Load balancer | Application Load Balancer | Routes HTTPS/WebSockets to `cloud` (3210), `site` (3211), and `dashboard` (6791) |

## Backend

Backend container logs go to CloudWatch; read them with [`stacktape logs`](/cli/logs).

### Compute resources

`backend.resources` defaults to `{ cpu: 0.5, memory: 1024 }` (dev-sized) and follows AWS Fargate's allowed CPU/memory pairs:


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
    resources: {
      myConvex
    }
  };
});
```


Starting points (benchmark with your own queries and subscriber counts):

| Use case | CPU | Memory | Notes |
|---|---|---|---|
| Dev / hobby | 0.5 vCPU | 1024 MB | A few dozen concurrent users |
| Production baseline | 1 vCPU | 2048 MB | Hundreds of concurrent subscribers |
| Heavier production | 2 vCPU | 4096 MB | Thousands of subscribers, vector search |
| Large-scale | 4 vCPU | 8192 MB | Larger single-process workloads |

### Single-process constraint

Open-source Convex is single-process: multiple backend replicas against one PostgreSQL database corrupt MVCC validation and reactive subscriptions. Stacktape locks scaling to `minInstances: 1, maxInstances: 1`, so scale vertically via `cpu`/`memory` or a larger EC2 instance.

### Fargate vs EC2

Tasks run on Fargate by default. Pass `instanceTypes` to run on EC2 instead (CPU and memory then come from the instance type; `enableWarmPool: true` keeps a standby instance ready for faster replacements when `instanceTypes` has one entry):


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
    resources: {
      myConvex
    }
  };
});
```


### Backend image

Stacktape pins a tested `ghcr.io/get-convex/convex-backend` digest by default. Override `backend.image` only to test a release or roll back. Test upgrades on staging first, because new versions can trigger internal data migrations.

## Dashboard

Enabled by default (`{ cpu: 0.25, memory: 512 }`), serving Convex's Next.js admin UI (data browser, logs, REPL, env vars, snapshots). Override `dashboard.image` only when pinning a specific `ghcr.io/get-convex/convex-dashboard` release.

### Dashboard resources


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
    resources: {
      myConvex
    }
  };
});
```


### Restricting dashboard access

The dashboard has no user login. Only the admin key protects it, and it is internet-reachable by default (Stacktape warns on deploy). Restrict it to office or VPN CIDRs in production:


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
    resources: {
      myConvex
    }
  };
});
```


### Disabling the dashboard

Set `dashboard.enabled: false` to omit the container and manage deployments with `npx convex`. Omit `customDomains.dashboard` when disabled (validation rejects it).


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
    resources: {
      myConvex
    }
  };
});
```


## Database

Stacktape provisions a dedicated single-AZ RDS PostgreSQL 16 instance (`db.t4g.micro`, ~$13/month) with 1-day backup retention and `scoping-workloads-in-vpc` accessibility. Convex requires exclusive ownership of its PostgreSQL instance, so you cannot point it at an existing database.

`database.engine` accepts `RdsEngine`, `AuroraServerlessV2Engine`, or `AuroraEngine` (PostgreSQL 13+; see [relational database](/resources/databases/relational-database)):

| Engine | Best for | Idle cost context |
|---|---|---|
| **RDS PostgreSQL** (default) | Predictable workloads, lowest idle cost | ~$13/month for `db.t4g.micro` |
| **Aurora Serverless v2** | Highly variable traffic, auto-scales ACU | Higher idle cost due to minimum ACU billing |
| **Aurora** (provisioned) | Multi-AZ failover and high availability | Fixed instance pricing |

Key overrides: `automatedBackupRetentionDays` (0–35, default `1`), `preferredMaintenanceWindow`, `logging`, and `accessibility` (keep `scoping-workloads-in-vpc`; avoid `internet`).

## Storage

`storage` applies shared settings across all five private, encrypted S3 buckets (`modules`, `files`, `search`, `exports`, `snapshot_imports`). Enable `versioning: true` in production to protect against overwrites or deletes (extra storage cost), and add `lifecycleRules` for expiration or storage-class transitions:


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
    resources: {
      myConvex
    }
  };
});
```


## Custom domains

Without `customDomains`, Stacktape serves the three origins on separate ports of a `*.stacktape-app.com` domain (deploying [without a Stacktape account](/without-an-account/overview) requires setting `customDomains`).

| Origin | Default port | Purpose | Example domain |
|---|---|---|---|
| **cloud** | 3210 | API and WebSocket endpoint for `convex-js` clients | `api.myapp.com` |
| **site** | 3211 | `httpAction()` routes (webhooks, OAuth callbacks) | `webhooks.myapp.com` |
| **dashboard** | 6791 | Admin dashboard UI (required if enabled) | `convex-admin.myapp.com` |

Stacktape manages DNS and TLS via Route 53 by default. For [external DNS](/resources/networking/custom-domains#external-dns), set `disableDnsRecordCreation: true` and `customCertificateArn`, then point the hostnames at the load balancer.

## Deletion protection and alarms

- **Deletion protection:** set `deletionProtection: true` (default `false`) in production to turn on RDS deletion protection and `Retain` policies on all five S3 buckets. To delete later, set it back to `false` and redeploy first.
- **Alarms:** accepts `ApplicationLoadBalancerAlarm` and `RelationalDatabaseAlarm` [alarms](/observability/alarms), plus `disabledGlobalAlarms` for [legacy rule migration](/observability/alarms#migrating-legacy-console-alarm-rules).

## Dev mode

[`stacktape dev`](/local-development/dev-mode-overview) provisions AWS resources for Convex (incurring AWS charges) and does not run a local Docker backend. `dev.remote: true` is accepted by the schema but doesn't connect to an existing deployment. Deploy a separate dev stage and [pass its URL to your app](#passing-the-convex-url-to-other-workloads) instead.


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
    resources: {
      myConvex
    }
  };
});
```


## Referencing parameters

The Convex URLs are [referenceable parameters](/configuration/referenceable-parameters). Use `myConvex.url` for the cloud origin in `ConvexProvider`. `adminKey` and `instanceSecret` are stored in encrypted SSM parameters; keep both out of client-side code.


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

### How much does self-hosted Convex cost on AWS?

About $78/month without traffic for the defaults in `eu-west-1`. The load balancer and the two containers are most of it, and each has public IPv4 addresses that AWS bills:


Turning the dashboard off saves about $12 a month. Larger containers or RDS instances cost more.

### Can I scale the Convex backend horizontally?

No. Open-source Convex is single-process; running multiple replicas against one PostgreSQL database corrupts transactions and reactive subscriptions. Scale vertically with `backend.resources`.

### How do I back up my Convex data?

RDS daily backups run automatically (1-day retention by default; raise `database.automatedBackupRetentionDays` up to 35). Pair that with `storage.versioning: true` for S3 recovery and `npx convex export` for portable snapshots.

### Can I point Convex at my existing PostgreSQL database?

No. Convex requires exclusive ownership of its PostgreSQL instance. You can switch `database.engine` between RDS PostgreSQL (default), Aurora Serverless v2, and provisioned Aurora (PostgreSQL 13+).
