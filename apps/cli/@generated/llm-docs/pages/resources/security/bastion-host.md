# Bastion Host

A Stacktape bastion host is an Amazon Linux 2023 EC2 instance inside an Auto Scaling group for keyless access to private VPC resources such as [relational databases](/resources/databases/relational-database), [Redis caches](/resources/databases/redis), and [OpenSearch domains](/resources/databases/opensearch). Connections run over AWS Systems Manager, so there are no SSH keys to manage.


> Picture: Your laptop opens a tunnel to AWS Systems Manager, and the bastion in a public subnet of your VPC opened its own connection to Systems Manager from the inside. From the bastion, the tunnel reaches mainDb and the cache, which accept no connections from the internet. The bastion has no open inbound port.


**Pricing:** About $7.50/month for the default `t3.micro` instance (varies by region), plus storage, public IPv4, logs, and data transfer.

## When to use

- **Database GUI tools:** port-forward private databases so pgAdmin, DBeaver, or TablePlus connect over `localhost`.
- **Ad-hoc queries:** run [`bastion tunnel`](/cli/bastion-tunnel) for local clients or [`query sql`](/cli/query-sql) for one-off queries.
- **Connectivity debugging:** check VPC routing, security groups, and DNS from inside the VPC.
- **Maintenance and migrations:** run scripts that need direct VPC network access.

## When NOT to use

- **Public resources:** if resources are publicly reachable, connect directly or use [deployment scripts](/resources/advanced/deployment-scripts).
- **Automated tasks on public targets:** use [lifecycle hooks](/configuration/hooks-and-scripts) with `connectTo` instead of running a persistent EC2 instance. (For private VPC targets, `bastion-script` and `local-script-with-bastion-tunneling` still require a bastion.)
- **Bulk transfers:** traffic passes through one small instance; use AWS Direct Connect or a VPN for large imports or continuous replication.

## Basic example

All `Bastion` properties are optional. By default Stacktape launches a `t3.micro` instance with CloudWatch logging enabled for `messages`, `secure`, and `audit`.


Example (TypeScript):

```typescript
import { defineConfig, Bastion } from 'stacktape';
export default defineConfig(() => {
  const bastion = new Bastion({});

  return {
    resources: {
      bastion
    }
  };
});
```


## Connecting to private resources

### Tunnels

For a private database or Redis cluster, open the resource in the Stacktape Console, click **Connect**, and select **From your laptop** to copy the exact tunnel command for that stage and region.

From the CLI, run [`bastion tunnel`](/cli/bastion-tunnel) directly:

```bash
stacktape bastion tunnel <resource-name> --stage production --region eu-west-1
```

Supported tunnel targets:

| Resource type | Example use case |
|---|---|
| [Relational database](/resources/databases/relational-database) | Connect pgAdmin, DBeaver, or `psql` to a private RDS instance |
| [Redis cache](/resources/databases/redis) | Connect RedisInsight or `redis-cli` to a private ElastiCache cluster |
| [Application load balancer](/resources/networking/application-load-balancer) | Reach internal APIs or admin panels behind a private ALB |
| [Private service](/resources/compute/private-service) | Reach a private service fronted by an ALB |

Targets with multiple endpoints (such as writer/reader nodes or read replicas) are all tunneled automatically.

### Interactive shell

[`bastion shell`](/cli/bastion-session) opens an interactive shell on the bastion over AWS Systems Manager:

```bash
stacktape bastion shell --stage production --region eu-west-1
```

Pre-install tools you want in every session (`psql`, `redis-cli`, `jq`) using [`runCommandsAtLaunch`](#startup-commands).

## Scripts

Two [`scripts`](/configuration/hooks-and-scripts) types use a bastion in lifecycle hooks (`beforeDeploy`, `afterDeploy`, `beforeDelete`, `afterDelete`, `beforeDev`, `afterDev`):

- **`bastion-script`:** runs commands directly on the bastion inside your VPC and streams output to your terminal.
- **`local-script-with-bastion-tunneling`:** runs on your machine while tunneling VPC targets through the bastion and rewriting `connectTo` environment variables to the local tunnel ports.

When a stack defines multiple bastions, set `bastionResource` to choose which one runs the script.

## Instance size

`instanceSize` defaults to `t3.micro`, which is enough for tunneling and admin shells. Increase it only if you run compute-heavy scripts on the bastion.


Example (TypeScript):

```typescript
import { defineConfig, Bastion } from 'stacktape';
export default defineConfig(() => {
  const bastion = new Bastion({
    instanceSize: 't3.small'
  });

  return {
    resources: {
      bastion
    }
  };
});
```


## Startup commands

Use `runCommandsAtLaunch` to install tools on first boot. Commands run as root on Amazon Linux 2023 (`yum` and `dnf` are available, no `sudo` needed).


Example (TypeScript):

```typescript
import { defineConfig, Bastion } from 'stacktape';
export default defineConfig(() => {
  const bastion = new Bastion({
    runCommandsAtLaunch: ['yum install -y postgresql15', 'yum install -y redis6']
  });

  return {
    resources: {
      bastion
    }
  };
});
```


> **Warning:** Changing `runCommandsAtLaunch` after the first deploy replaces the EC2 instance and wipes any files stored on it. Treat the bastion as disposable.


## Logging

The CloudWatch agent collects three log streams by default. Read them on the bastion's **Logs** tab in the Stacktape Console. Each stream supports [log forwarding](/observability/log-forwarding) and can be turned off with `disabled: true`.

| Log type | Source path | Default retention | Captures |
|---|---|---|---|
| `messages` | `/var/log/messages` | 30 days | Startup info, kernel messages, service logs |
| `secure` | `/var/log/secure` | 180 days | Login attempts, authentication events |
| `audit` | `/var/log/audit/audit.log` | 365 days | Linux audit security events |

Allowed `retentionDays` values: 1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1827, or 3653.


Example (TypeScript):

```typescript
import { defineConfig, Bastion } from 'stacktape';
export default defineConfig(() => {
  const bastion = new Bastion({
    logging: {
      messages: { retentionDays: 14 },
      secure: { retentionDays: 365 },
      audit: { disabled: true }
    }
  });

  return {
    resources: {
      bastion
    }
  };
});
```


The current CLI writes 365 days whenever `retentionDays` is explicitly set. Omit `retentionDays` to keep the defaults above, or check `RetentionInDays` in [`stacktape synth`](/cli/synth) before relying on a custom policy.

## Examples

### Bastion with database tooling

Install database clients and `jq` on boot for [`bastion shell`](/cli/bastion-session) sessions:


Example (TypeScript):

```typescript
import { defineConfig, Bastion } from 'stacktape';
export default defineConfig(() => {
  const bastion = new Bastion({
    runCommandsAtLaunch: [
      'yum install -y postgresql15',
      'yum install -y redis6',
      'yum install -y jq'
    ]
  });

  return {
    resources: {
      bastion
    }
  };
});
```


### Bastion with compliance logging

Requests 7 days for `messages` and 731 days for `secure` and `audit` (the current CLI generates 365 days for all three log groups when explicit values are set):


Example (TypeScript):

```typescript
import { defineConfig, Bastion } from 'stacktape';
export default defineConfig(() => {
  const bastion = new Bastion({
    instanceSize: 't3.micro',
    logging: {
      messages: { retentionDays: 7 },
      secure: { retentionDays: 731 },
      audit: { retentionDays: 731 }
    }
  });

  return {
    resources: {
      bastion
    }
  };
});
```


## API Reference


### Definition: `BastionProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/bastion` with definition name `BastionProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `instanceSize` | no | `string` | `t3.micro` |
| `logging` | no | `BastionLoggingConfig` | - |
| `runCommandsAtLaunch` | no | `Array<string>` | - |


## FAQ

### How much does a bastion host cost?

Budget about $7.50/month for continuous `t3.micro` compute while the stage is awake, plus storage, networking, and CloudWatch Logs charges. Sleeping a stage stops the bastion.

### Can I connect a database GUI to a private database?

Yes. Open the database in the Stacktape Console and click **Connect** → **From your laptop** (or run [`bastion tunnel`](/cli/bastion-tunnel)) to forward the endpoint to a local port, then point pgAdmin, DBeaver, TablePlus, or DataGrip at `localhost`.

### Can I run database migrations through a bastion?

Yes. Use `bastion-script` to run commands directly inside the VPC, or `local-script-with-bastion-tunneling` to run local migration tools while Stacktape tunnels and rewrites `connectTo` variables to local ports.

### Bastion host vs VPN — which should I use?

Use a bastion for ad-hoc shell sessions and database port forwarding without SSH keys. Use a VPN (AWS Client VPN, OpenVPN, or WireGuard) when many engineers need always-on, full network access into the VPC.
