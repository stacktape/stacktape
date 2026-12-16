# Multi-Region Deployments

Each Stacktape stack deploys to one AWS region. To serve distant users with low API latency, meet regional data-residency rules, or survive a regional AWS outage, deploy the same config to multiple regions as independent stacks. Each region gets its own CloudFormation stack, compute, databases, and networking. You add two things yourself: the DNS records that send users to a region, and the replication between the databases.


> Picture: Users reach Route 53, which sends each of them to one of two regions. eu-west-1 and us-east-1 each have their own stack with a web service api and a database mainDb. Both databases connect to the replication between them, which you set up yourself.


Start with a single region plus a [CDN](/resources/networking/cdn) if static asset speed is your main goal. Multi-region multiplies infrastructure spend per region and requires you to configure cross-region data replication and Route 53 routing separately.

## Deploying to multiple regions

### From the Console

In the Stacktape Console, open your project under **Projects**:

- **Automated deploys**: open **Git deployments** and create one **New Git deployment** rule per target region (mapping the same branch to each region). See [GitOps with Console](/ci-cd-and-gitops/gitops-with-console).
- **Manual stage creation**: click **New stage**, pick the target region, and deploy a commit from your repository (or copy the generated CLI command).

### From the CLI or custom CI/CD

Run [`stacktape deploy`](/cli/deploy) once per region (or as a parallel/sequential matrix job in [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd)):

```bash
stacktape deploy --stage production --region eu-west-1
```

```bash
stacktape deploy --stage production --region us-east-1
```

Each command creates an independent CloudFormation stack with no automatic state sync or cross-region rollback. Check that every AWS service in your config is available in each target region.

## Sharing one config across regions

Reuse the same `stacktape.ts` in every region. If you set a default `region` in `defineConfig({ region: 'eu-west-1' }, ...)`, passing `--region` overrides it for that deploy.

Destructure `region` in `defineConfig(({ region, stage }) => ...)` when instance sizes, scaling, or domains need to differ per region (in YAML, use [`$Region()`](/deployment-and-lifecycle/deploy-time-parameters)).


Example (TypeScript):

```typescript
import { defineConfig, WebService, DockerfilePackaging } from 'stacktape';

export default defineConfig(({ region }) => {
  const api = new WebService({
    packaging: new DockerfilePackaging({
      buildContextPath: '.',
      dockerfilePath: './Dockerfile'
    }),
    resources: {
      cpu: 1,
      memory: region === 'us-east-1' ? 4096 : 2048
    }
  });

  return {
    resources: {
      api
    }
  };
});
```


## Multi-region patterns

- **Active-active**: every region serves live traffic simultaneously via Route 53 latency-based or geolocation routing (configured in Route 53 or [raw CloudFormation resources](/configuration/overrides-and-escape-hatches)). Costs scale roughly Nx for N regions and require cross-region data replication.
- **Active-passive (failover)**: one primary region takes all traffic while a smaller standby region waits behind Route 53 health checks and failover routing. Avoids multi-writer conflicts; failover time depends on health-check speed, DNS TTLs, and standby warm-up.
- **Region per audience**: route EU customers to `eu-west-1` and US customers to `us-east-1`, keeping each customer's data, backups, and logs in their assigned region.

## Cross-region data replication

Deploying to two regions doesn't sync their data. Configure replication separately (using AWS directly or [overrides](/configuration/overrides-and-escape-hatches) where exposed in CloudFormation):

| Strategy | Service | Consistency | Best for |
|----------|---------|-------------|----------|
| DynamoDB global tables | DynamoDB | Eventual or strong (depending on config/region) | Sessions, user preferences, feature flags |
| Aurora Global Database | Aurora PostgreSQL/MySQL | Async replication (single writer) | Read-heavy workloads |
| S3 Cross-Region Replication | S3 | Eventual | Static assets, backups, uploads |
| Application-level sync | Custom | You control | Selective replication, custom conflict rules |


> **Warning:** Cross-region replication adds AWS charges: replicated write capacity on DynamoDB global tables, secondary reader instances on Aurora Global Database, and PUT requests plus cross-region transfer on S3 CRR.


## Restricting allowed regions

In the Stacktape Console, go to **Security → Guardrails**, enable **Region restriction**, choose your **Allowed regions** (such as `eu-west-1` and `eu-central-1`), and pick all stages or production stages only. Stacktape checks the region after `beforeDeploy` hooks and before packaging. See [Region restriction guardrail](/guardrails/deployment#region-restriction).

## Monitoring and deleting regional stacks

Logs, metrics, and alarms are scoped per region:

- **Console**: open **Observability → Logs** (the resource picker searches across projects, stages, and regions and labels each entry with its region), or open each regional stage from **Projects**. To delete a regional stage, open its **Settings** tab and click **Delete stage**.
- **CLI**: pass `--region` to [`stacktape logs`](/cli/logs) and [`stacktape delete`](/cli/delete):

```bash
stacktape logs api --stage production --region eu-west-1
```

```bash
stacktape delete --stage production --region eu-west-1
```

Remove or update external Route 53 records pointing at a region before deleting its stack so traffic doesn't hit deleted endpoints.

## FAQ

### How many regions can I deploy to?

Any region supported by Stacktape, enabled in your AWS account, and allowed by your organization's **Region restriction** guardrail. Check service availability in each region.

### Can I use the same stage name in multiple regions?

Yes. Deploying `--stage production` to `eu-west-1` and `us-east-1` creates two regional stacks with the same name; choose distinct names for globally named resources like S3 buckets.

### What happens if one region's deployment fails?

Only that region's stack is affected; other regional stacks keep their own deployments. Check the failed region's CloudFormation events and [rollback settings](/deployment-and-lifecycle/deploying-stacks#automatic-rollback).

### How do custom domains and DNS routing work with multi-region?

Each regional stack can attach its own [custom domain](/resources/networking/custom-domains), while cross-region Route 53 policies (latency, geolocation, weighted, or failover) are configured separately in Route 53 or [raw CloudFormation resources](/configuration/overrides-and-escape-hatches).
