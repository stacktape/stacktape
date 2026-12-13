# Database Guardrails

Database guardrails block non-compliant database configurations before they reach AWS. You can restrict allowed [relational database](/resources/databases/relational-database) engines, allow only reviewed provisioned instance sizes, require a VPC access mode for relational databases and OpenSearch, and require deletion protection on relational and [Aurora DSQL](/resources/databases/dsql) databases.

| Guardrail | Type identifier | Key property | Approach |
|---|---|---|---|
| [Engine restriction](#engine-restriction) | `database-engine-restriction` | `allowedEngines` | Allowlist |
| [Instance restriction](#instance-restriction) | `database-instance-restriction` | `allowedInstanceSizes` | Allowlist |
| [VPC-only databases](#vpc-only-databases) | `require-vpc-databases` | `enabled` | Boolean toggle |
| [Deletion protection](#deletion-protection) | `require-deletion-protection` | `enabled` | Boolean toggle |

Guardrails are managed in the [Stacktape Console](/stacktape-console/console-overview) under your organization settings, not in `stacktape.ts`. Each guardrail on this page can be scoped to **Every stage** (the default) or **Production stages** only. See [guardrails overview](/guardrails/overview) for setup and stage scoping, or [deployment](/guardrails/deployment), [security](/guardrails/security-and-data-protection), and [resource limit](/guardrails/resource-limits) guardrails for other rules.

## Engine restriction

`database-engine-restriction` restricts which [relational database](/resources/databases/relational-database) engines can be deployed. Any database whose `engine.type` is not in `allowedEngines` is blocked.

Guardrail definition shape (configured in the Stacktape Console):

```typescript
{
  type: 'database-engine-restriction',
  properties: {
    allowedEngines: ['postgres', 'aurora-postgresql']
  }
}
```

List each [relational database](/resources/databases/relational-database) engine separately. Allowing `postgres` alone doesn't allow Aurora PostgreSQL. Because this is an allowlist, newly added engine types stay blocked until you approve them.

**When to enable:** Standardize on one engine family across teams (for example, `['postgres', 'aurora-postgresql', 'aurora-postgresql-serverless-v2']`) or block engines with extra licensing costs.

**When to skip:** Small teams or early prototypes where choosing engines freely matters more than standardization.

## Instance restriction

`database-instance-restriction` limits provisioned RDS (primary and read replicas) and provisioned Aurora databases to reviewed instance sizes listed in `allowedInstanceSizes`. Aurora Serverless v2 engines do not pick an instance size and are unaffected.

Guardrail definition shape (configured in the Stacktape Console):

```typescript
{
  type: 'database-instance-restriction',
  properties: {
    allowedInstanceSizes: ['db.t4g.medium', 'db.r6g.large']
  }
}
```

Using an allowlist fails closed when AWS releases new instance classes, instead of permitting them by default. Legacy `blockedInstanceSizes` definitions remain enforced until replaced.

**When to enable:** Prevent surprise bills from oversized classes like `db.r5.4xlarge` without reviewing every PR by hand.

**When to skip:** Organizations that use only serverless databases or already review every database change.


> **Warning:** Each allowed size must match the exact AWS instance class string. Update the allowlist when your team adopts a new instance family or size.


## VPC-only databases

`require-vpc-databases` requires [relational databases](/resources/databases/relational-database) and [OpenSearch domains](/resources/databases/opensearch) to set `accessibility.accessibilityMode` to `'vpc'` or `'scoping-workloads-in-vpc'` (the default is `'internet'`). DynamoDB and Redis are not checked. [Aurora DSQL](/resources/databases/dsql) currently uses its public service endpoint in Stacktape, so any stack with `dsql-database` fails this guardrail closed until Stacktape supports its PrivateLink endpoint.

Guardrail definition shape (configured in the Stacktape Console):

```typescript
{
  type: 'require-vpc-databases',
  properties: {
    enabled: true
  }
}
```

**When to enable:** Use this to restrict access to production databases. For relational databases, the guardrail checks the mode only. Review `accessibility.whitelistedIps` for additional access and set `accessibility.forceDisablePublicIp: true` to remove the public IP. For local queries, connect through a [bastion host](/resources/security/bastion-host) with [`stacktape bastion tunnel`](/cli/bastion-tunnel).

**When to skip:** Development stages where developers connect directly from local tools without a bastion. Scope this guardrail to **Production stages** so dev stages stay convenient while production stays private.

## Deletion protection

`require-deletion-protection` requires deletion protection on every [relational database](/resources/databases/relational-database) and [Aurora DSQL database](/resources/databases/dsql). To delete a protected database, first adjust the guardrail and redeploy with protection disabled.

Guardrail definition shape (configured in the Stacktape Console):

```typescript
{
  type: 'require-deletion-protection',
  properties: {
    enabled: true
  }
}
```

On relational databases, `deletionProtection: true` passes on every stage. With `deletionProtection: 'production'`, Stacktape checks the config's stage type first, then the Console's, then the stage name. An ambiguous name such as `main` defaults to protected. If the setting resolves to `false` on a stage covered by the guardrail, the deploy fails.

**When to enable:** Production stages, or any stage holding data you can't recreate.

**When to skip:** Ephemeral development or preview stages (scope the guardrail to **Production stages**).

## Combining database guardrails

All four guardrails work independently; a stack must satisfy every active guardrail that applies to its stage.

| Guardrail | What it prevents |
|---|---|
| Engine restriction | Unapproved relational database engines |
| Instance restriction | Unreviewed provisioned RDS and Aurora instance sizes |
| VPC-only databases | Internet access mode on relational databases and OpenSearch domains |
| Deletion protection | Accidentally deletable relational and DSQL databases |

Start with **VPC-only databases** and **Deletion protection** scoped to **Production stages** to restrict network access and prevent accidental deletion. Add engine and instance restrictions once your team has settled on standard engines and sizes.

For this [relational database](/resources/databases/relational-database) to pass all four guardrails, include `postgres` in `allowedEngines` and add `db.t4g.micro` to the example instance allowlist above.


Example (TypeScript):

```typescript
import { defineConfig, RelationalDatabase, RdsEnginePostgres, $Secret } from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    credentials: {
      masterUserPassword: $Secret('database', 'password')
    },
    accessibility: {
      accessibilityMode: 'vpc'
    },
    deletionProtection: true
  });

  return { resources: { mainDatabase } };
});
```


## FAQ

### Why isn't my database guardrail in my stacktape.ts config file?

Guardrails are organization-level policies configured in the [Stacktape Console](/stacktape-console/console-overview), separate from the project config they govern. Your `stacktape.ts` declares the database; the Console's guardrails decide whether it is allowed to deploy.

### Why do engine and instance restrictions use allowlists?

Allowlists fail closed: new engines and newly released AWS instance classes stay blocked until an admin approves them. Older `blockedInstanceSizes` policies still work so existing rules don't break on upgrade.

### Should I use engine restriction or resource type restriction?

Use `resource-type-restriction` (see [resource limit guardrails](/guardrails/resource-limits)) to ban an entire resource type such as `relational-database` or `redis`. Use `database-engine-restriction` when relational databases are allowed but you want to standardize on specific engines like PostgreSQL.

### What happens when a guardrail blocks my deployment?

The CLI rejects the deploy before any non-compliant database reaches AWS and names the guardrail and resource. Fix the config (for example, pick an allowed engine or instance size, set `accessibilityMode: 'vpc'`, or enable `deletionProtection`) and deploy again.

### Which database guardrails should I enable first?

Enable **VPC-only databases** and **Deletion protection** on **Production stages** first. Use [alarms](/observability/alarms) to monitor databases after deployment. Add engine and instance restrictions once your team standardizes.

### Can a guardrail control my database costs?

Indirectly: `database-instance-restriction` blocks unapproved large instance classes before deploy, but it doesn't track AWS spend or pricing. For spend tracking and alerts, see [managing costs](/managing-costs/overview).
