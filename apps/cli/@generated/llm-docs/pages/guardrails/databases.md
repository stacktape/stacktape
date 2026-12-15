# Database Guardrails

Database guardrails block non-compliant database configs before they reach AWS: unapproved engines, unreviewed provisioned instance sizes, public network modes, and missing deletion protection. Configure them in the Console under **Security → Guardrails** (**Database restrictions** and **Security & data protection** sections), scoped to **Production stages** or **Every stage**.


| Console rule | Console section | Control | What it enforces |
|---|---|---|---|
| [Allowed database engines](#engine-restriction) | Database restrictions | Multi-select allowlist | Permitted [relational database](/resources/databases/relational-database) `engine.type` values |
| [Allowed database instance sizes](#instance-restriction) | Database restrictions | Comma-separated allowlist | Permitted provisioned RDS and Aurora instance classes |
| [Keep SQL and OpenSearch private](#vpc-only-databases) | Security & data protection | Toggle | VPC access mode on relational databases and OpenSearch; blocks Aurora DSQL |
| [Protect databases from deletion](#deletion-protection) | Security & data protection | Toggle | `deletionProtection` on relational and [Aurora DSQL](/resources/databases/dsql) databases |

See [Guardrails overview](/guardrails/overview) for setup, stage scoping, and all 18 rules.

## Engine restriction

**Allowed database engines** (`database-engine-restriction`) allows only the relational database engines you pick in the Console (for example, `PostgreSQL` and `Aurora PostgreSQL`). List each engine variant separately: allowing `postgres` does not allow `aurora-postgresql` or `aurora-postgresql-serverless-v2`. Because it is an allowlist, newly added engine types stay blocked until approved.

## Instance restriction

**Allowed database instance sizes** (`database-instance-restriction`) limits provisioned RDS (primary and read replicas) and provisioned Aurora databases to exact AWS instance class strings entered in the Console (for example, `db.t4g.medium, db.r6g.large`). Aurora Serverless v2 does not choose an instance class and is unaffected.

Using an allowlist fails closed when AWS releases new instance families, so update the list when your team adopts a new class. Legacy `blockedInstanceSizes` rules stay enforced until replaced.

## VPC-only databases

**Keep SQL and OpenSearch private** (`require-vpc-databases`) requires [relational databases](/resources/databases/relational-database) and [OpenSearch domains](/resources/databases/opensearch) to set `accessibility.accessibilityMode` to `'vpc'` or `'scoping-workloads-in-vpc'` (default is `'internet'`). DynamoDB and Redis are not checked. [Aurora DSQL](/resources/databases/dsql) currently uses its public service endpoint in Stacktape, so any stack with `dsql-database` fails this rule closed.

For relational databases, this rule checks `accessibilityMode` only. Review `accessibility.whitelistedIps` separately and set `accessibility.forceDisablePublicIp: true` to remove the public IP. Scope to **Production stages** if developers connect directly to dev databases; for private stages, connect through a [bastion host](/resources/security/bastion-host) with [`stacktape bastion tunnel`](/cli/bastion-tunnel).

## Deletion protection

**Protect databases from deletion** (`require-deletion-protection`) requires deletion protection on every relational database and [Aurora DSQL database](/resources/databases/dsql). To delete a protected database later, adjust the guardrail and redeploy with protection disabled first.

On relational databases, `deletionProtection: true` passes everywhere. With `deletionProtection: 'production'`, Stacktape checks the config's stage type first, then the Console's, then the stage name (ambiguous names such as `main` default to protected); if it resolves to `false` on a covered stage, the deploy fails.

## Compliant database example

Start with **Keep SQL and OpenSearch private** and **Protect databases from deletion** on **Production stages**, then add engine and instance allowlists once your team settles on standard sizes.

To pass all four guardrails with the config below, include `postgres` in **Allowed database engines** and `db.t4g.micro` in **Allowed database instance sizes**.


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

  return {
    resources: {
      mainDatabase
    }
  };
});
```


## FAQ

### Why do engine and instance restrictions use allowlists?

Allowlists fail closed: newly added database engines and newly released AWS instance classes stay blocked until an Owner or Admin approves them. Legacy `blockedInstanceSizes` policies still work until replaced.

### Should I use Allowed database engines or Blocked resource types?

Use **Blocked resource types** ([Deployment guardrails](/guardrails/deployment#resource-type-restriction)) to ban an entire resource type such as `relational-database` or `redis`. Use **Allowed database engines** when relational databases are permitted but you want to standardize on specific engines like PostgreSQL.

### Can database guardrails cap my database spend?

Only indirectly: **Allowed database instance sizes** blocks unapproved large classes before deploy, but doesn't track storage, I/O, or monthly AWS spend. Use [budgets](/managing-costs/budgets) and [managing costs](/managing-costs/overview) for spend tracking and alerts.
