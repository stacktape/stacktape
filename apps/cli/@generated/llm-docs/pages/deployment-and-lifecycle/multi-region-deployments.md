# Multi-Region Deployments

Each Stacktape stack deploys to one AWS region. To serve users in multiple geographies with low latency or meet data-residency rules, deploy the same configuration to multiple regions as independent stacks. Each region gets its own CloudFormation stack with its own compute, databases, and networking.

## When to use multi-region

If static asset speed is your main concern, start with a single region and a [CDN](/resources/networking/cdn). Consider multiple regions when:

- Dynamic API or database round trips are too slow for distant users.
- You need to keep different customers' data in specific regions.
- You need active-active redundancy so a regional AWS outage doesn't take your product offline.

## When NOT to use multi-region

Most applications don't need multi-region, and the cost and operational overhead are steep:

- Compute, databases, and networking costs multiply with every region.
- Cross-region data sync (DynamoDB global tables, Aurora Global Database, S3 replication, or custom sync) is not configured automatically by Stacktape.
- Monitor each region's CloudWatch logs and alarms separately.
- You need to configure cross-region DNS routing separately.

Start with one region and add a second when latency, data residency, or failover requirements justify the cost.

## How it works

Run [`stacktape deploy`](/cli/deploy) once per target region with `--region`:

Deploy to Europe:

```bash
stacktape deploy --stage production --region eu-west-1
```

Deploy to North America:

```bash
stacktape deploy --stage production --region us-east-1
```

Each command creates an independent CloudFormation stack in that region. The two stacks share no state, replication, or failover rules automatically.

## Choosing regions

Pick regions close to your users. Check that Stacktape supports each region and that every AWS service your stack uses is available there.

## Sharing configuration across regions

You can reuse the same `stacktape.ts` in each region. This [web service](/resources/compute/web-service) uses `DockerfilePackaging` with 1 vCPU and 2,048 MB of memory. Other packaging options include [`js-bundle`](/packaging/containers/js-bundle), [`buildpack`](/packaging/containers/buildpack), and [`prebuilt-image`](/packaging/containers/prebuilt-image).


Example (TypeScript):

```typescript
import { defineConfig, WebService, DockerfilePackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new WebService({
    packaging: new DockerfilePackaging({
      buildContextPath: '.',
      dockerfilePath: './Dockerfile'
    }),
    resources: {
      cpu: 1,
      memory: 2048
    }
  });

  return { resources: { api } };
});
```


If you declare a default `region` in `defineConfig({ region: 'eu-west-1' }, ...)`, passing `--region` on the CLI overrides it for that deploy.

The `defineConfig` callback receives `region`, `stage`, `projectName` (when declared or passed via `--project`/defaults), `command`, `awsProfile`, `cliArgs`, and `user` (with `id`, `name`, and `email` when the command authenticates with the Console). Destructure `region` (for example `defineConfig(({ region, stage }) => ...)`) when scaling targets, instance sizes, or domains need to differ per region. For string-only substitutions in YAML, use [`$Region()`](/deployment-and-lifecycle/deploy-time-parameters) or [directives](/configuration/directives).

## Multi-region patterns

### Active-active

Every region serves production traffic at the same time. Route 53 latency-based routing favors the region with the lowest estimated latency. Geolocation routing follows the geographic rules you configure.

- **Data**: use DynamoDB global tables, Aurora Global Database (single writer with cross-region read replicas), or application-level replication.
- **DNS**: configure Route 53 policies separately, for example in the AWS Console or with [raw CloudFormation resources](/configuration/overrides-and-escape-hatches).
- **Tradeoff**: full infrastructure cost in every region (roughly Nx for N regions) plus cross-region data consistency complexity.

### Active-passive (failover)

One primary region handles all traffic while a secondary region stays deployed on standby. Route 53 health checks and failover routing (configured outside Stacktape) shift traffic to the secondary region if the primary goes down.

Because only one region takes writes at a time, you avoid multi-writer conflicts. Failover time depends on how quickly health checks detect the outage, how long clients cache DNS records, and how soon the standby can serve traffic. Smaller standby instances reduce running costs.

### Region per audience

Route each customer to their assigned region (for example, EU customers to `eu-west-1` and US customers to `us-east-1`). Keep their data in that region and check where backups and logs are stored.

## Cross-region data considerations

Deploying the same configuration in two regions doesn't sync their data. Choose an AWS replication option or sync at the application layer.

| Strategy | Service | Consistency | Best for |
|----------|---------|-------------|----------|
| DynamoDB global tables | DynamoDB | Eventual or strong, depending on configuration and region support | Session stores, user preferences, feature flags |
| Aurora Global Database | Aurora PostgreSQL/MySQL | Async replication | Read-heavy workloads with single-region writes |
| S3 Cross-Region Replication | S3 | Eventual consistency | Static assets, backups, uploaded files |
| Application-level sync | Custom | You control | Complex business logic, selective replication |

Configure replication separately. You can use [overrides](/configuration/overrides-and-escape-hatches) for replication settings exposed on a generated CloudFormation resource.


> **Warning:** Cross-region replication adds AWS charges: replicated write capacity on DynamoDB global tables, secondary reader instances on Aurora Global Database, and PUT requests plus cross-region transfer on S3 CRR.


## Automating multi-region deploys

Run one `stacktape deploy --region <region>` job per region in CI/CD or GitOps. You can run them in parallel or deploy one region at a time.

### CI/CD pipelines

Use a matrix job in GitHub Actions, GitLab CI, or another pipeline. See [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) for authentication setup. A CloudFormation rollback in one region doesn't roll back successful deployments in other regions.

### GitOps with Console

See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console) for configuring per-stage and per-region automated deployments in the Stacktape Console.

## Restricting allowed regions

In your organization's [Stacktape Console](/stacktape-console/console-overview) settings, configure the [Region restriction guardrail](/guardrails/deployment#region-restriction). Set `allowedRegions` (for example, `eu-west-1` and `eu-central-1`) and choose all stages or production stages only. On a local deploy connected to the Console, the CLI checks the region for those stages after `beforeDeploy` hooks and before packaging.

Other deployment guardrails (`stage-restriction`, `command-restriction`, `resource-type-restriction`) can restrict stages, commands, and resource types the same way. See [Guardrails overview](/guardrails/overview).

## Monitoring multi-region stacks

Logs, alarms, and metrics are scoped per region. Pass `--region` to [`stacktape logs`](/cli/logs) to inspect a specific region:

```bash
stacktape logs api --stage production --region eu-west-1
```

```bash
stacktape logs api --stage production --region us-east-1
```

See [Observability](/observability/overview) for alarms, metrics, and incident tracking.

## Deleting multi-region stacks

Delete each region's stack separately with [`stacktape delete`](/cli/delete):

```bash
stacktape delete --stage production --region eu-west-1
```

```bash
stacktape delete --stage production --region us-east-1
```

If you have external Route 53 routing pointing at a region, remove or update those DNS records before deleting the stack so traffic doesn't route to deleted endpoints.

## FAQ

### How many regions can I deploy to?

You can deploy to each region supported by Stacktape, enabled in your account, and allowed by your organization's guardrails. Check service availability in each region.

### Can I use the same stage name in multiple regions?

Yes. Deploying `--stage production` to `eu-west-1` and `us-east-1` creates two regional stacks with the same name. Choose distinct names for globally named resources such as S3 buckets.

### How do I keep databases in sync across regions?

Use DynamoDB global tables, Aurora Global Database (single writer with async cross-region read replicas), S3 Cross-Region Replication, or application-level sync depending on your consistency requirements.

### Do I need multi-region, or is a single region plus a CDN enough?

Start with one region and a [CDN](/resources/networking/cdn) for global static and cacheable responses. Add more regions only when dynamic API latency is unacceptable for distant users, compliance requires regional data residency, or you need active-active disaster recovery.

### What happens if one region's deployment fails?

Check the failed region's CloudFormation events and [rollback settings](/deployment-and-lifecycle/deploying-stacks#automatic-rollback). Other regional stacks keep their own deployments. If your pipeline stopped early, check which jobs ran before retrying.

### How do custom domains and DNS routing work with multi-region?

Each regional stack can attach its own [custom domain](/resources/networking/custom-domains), while cross-region Route 53 routing policies (latency, geo-location, weighted, or failover) need separate configuration in Route 53 or [raw CloudFormation resources](/configuration/overrides-and-escape-hatches). Remove a region's DNS records before deleting its stack.
