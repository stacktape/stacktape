# Bastion Host

A Stacktape bastion host is an Amazon Linux 2023 EC2 instance inside an Auto Scaling group that gives you keyless access to private resources in your VPC, such as [relational databases](/resources/databases/relational-database), [Redis caches](/resources/databases/redis), and [OpenSearch domains](/resources/databases/opensearch). It connects through AWS Systems Manager, so there are no SSH keys to generate, distribute, or rotate.

**Pricing:** About $7.50 per month for the default `t3.micro` instance alone. Rates vary by region. Storage, public IPv4 addresses, logs, and data transfer can add to the cost.

## When to use

Add a bastion host when your stack has private VPC resources and you need interactive or ad-hoc access from your machine:

- **Database GUI tools:** port-forward private databases so pgAdmin, DBeaver, or TablePlus connect via `localhost`.
- **Ad-hoc queries:** run [`bastion tunnel`](/cli/bastion-tunnel) for local database clients, or [`query sql`](/cli/query-sql) for command-line queries against private databases.
- **Connectivity debugging:** check VPC networking, security groups, and DNS resolution from inside the VPC.
- **Maintenance scripts:** run migrations or data-fix scripts that need direct VPC network access.

## When NOT to use

- **No private resources:** if your resources are publicly reachable, direct client access or deployment scripts are simpler.
- **Automated-only access to public targets:** use [deployment scripts](/resources/advanced/deployment-scripts) or [lifecycle hooks](/configuration/hooks-and-scripts) with `connectTo` instead of running a persistent EC2 instance. For private VPC targets, `local-script-with-bastion-tunneling` and `bastion-script` still need a bastion; use `bastionResource` to choose which one when your stack has more than one.
- **High-bandwidth transfers:** traffic passes through one small instance. For bulk imports, exports, or continuous replication, use AWS Direct Connect or a VPN.

## Basic example

All `Bastion` properties are optional. The default instance size is `t3.micro`, and CloudWatch logging for `messages`, `secure`, and `audit` is enabled by default. See [Logging](#logging) for retention defaults.


Example (TypeScript):

```typescript
import { defineConfig, Bastion } from 'stacktape';
export default defineConfig(() => {
  const bastion = new Bastion({});

  return {
    resources: { bastion }
  };
});
```


After deploying, use [`bastion shell`](/cli/bastion-session) to open an interactive shell or [`bastion tunnel`](/cli/bastion-tunnel) to create port-forwarding tunnels to private resources.

## Connecting to private resources

Stacktape provides two CLI commands for working with a bastion: an interactive shell and port-forwarding tunnels.

### Interactive shell

[`bastion shell`](/cli/bastion-session) opens an interactive shell on the bastion instance over AWS Systems Manager, with no SSH keys required.

```bash
stacktape bastion shell --stage production --region eu-west-1
```

Install the tools you want available in every session (database clients, `jq`, network utilities) via [`runCommandsAtLaunch`](#startup-commands). See the [`bastion shell` CLI reference](/cli/bastion-session) for options.

### Tunnels

[`bastion tunnel`](/cli/bastion-tunnel) maps a private resource's remote endpoint to a local port so your local tools can connect through `localhost`.

```bash
stacktape bastion tunnel <resource-name> --stage production --region eu-west-1
```

Pass a Stacktape resource name as the target. Supported tunnel targets:

| Resource type | Example use case |
|---|---|
| [Relational database](/resources/databases/relational-database) | Connect pgAdmin, DBeaver, or `psql` to a private RDS instance |
| [Redis cache](/resources/databases/redis) | Connect RedisInsight or `redis-cli` to a private ElastiCache cluster |
| [MongoDB Atlas cluster](/resources/databases/mongodb-atlas) | Connect local MongoDB tools to a private MongoDB Atlas cluster |
| [Application load balancer](/resources/networking/application-load-balancer) | Access internal APIs or admin panels behind a private ALB |
| [Private service](/resources/compute/private-service) | Reach a private service fronted by an application load balancer |

If the target has multiple endpoints (such as a Redis cache with separate writer and reader nodes, or a relational database with read replicas), all endpoints are tunneled automatically. See the [`bastion tunnel` CLI reference](/cli/bastion-tunnel) for options.

## Scripts

Two script types use a bastion for automated tasks. Configure them in the [`scripts`](/configuration/hooks-and-scripts) section and attach them to lifecycle hooks (`beforeDeploy`, `afterDeploy`, `beforeDelete`, `afterDelete`, `beforeDev`, and `afterDev`).

- **Bastion scripts (`bastion-script`)** run commands directly on the bastion instance inside your VPC and stream output to your terminal. Use this when the script needs direct VPC access or tools installed on the bastion.
- **Local scripts with bastion tunneling (`local-script-with-bastion-tunneling`)** run on your machine while tunneling VPC connections through the bastion. Environment variables injected by `connectTo` are rewritten to point at the local tunneled ports, so local Node.js or Python migration runners work without changing connection strings.

Both script types accept `bastionResource` to pick a specific bastion when your stack defines more than one. See [hooks and scripts](/configuration/hooks-and-scripts) for full configuration.

## Instance size

`instanceSize` is an EC2 instance type string. The default is `t3.micro`, which is sufficient for tunneling and basic admin tasks. Increase the size only if you run compute-intensive scripts directly on the bastion (data processing, heavy compilation).


Example (TypeScript):

```typescript
import { defineConfig, Bastion } from 'stacktape';
export default defineConfig(() => {
  const bastion = new Bastion({
    instanceSize: 't3.small'
  });

  return {
    resources: { bastion }
  };
});
```


## Startup commands

Use `runCommandsAtLaunch` to install CLI tools, database clients, or other software when the bastion instance first boots. Commands run as root, so `sudo` is not needed.


Example (TypeScript):

```typescript
import { defineConfig, Bastion } from 'stacktape';
export default defineConfig(() => {
  const bastion = new Bastion({
    runCommandsAtLaunch: ['yum install -y postgresql15', 'yum install -y redis6']
  });

  return {
    resources: { bastion }
  };
});
```


The bastion runs Amazon Linux 2023, so `yum` and `dnf` are available for installing tools like `psql`, `redis-cli`, MySQL clients, or `jq`.


> **Warning:** Changing `runCommandsAtLaunch` after the initial deploy replaces the EC2 instance, and any files stored on the old instance are lost. Treat the bastion as disposable and keep no important data on it.


## Logging

The CloudWatch agent collects three log streams from the bastion by default. Each stream has its own retention period and can be disabled with `disabled: true`.

| Log type | Source path | Default retention | What it captures |
|---|---|---|---|
| `messages` | `/var/log/messages` | 30 days | Startup info, kernel messages, service logs |
| `secure` | `/var/log/secure` | 180 days | Login attempts, authentication events |
| `audit` | `/var/log/audit/audit.log` | 365 days | Detailed security events from the Linux audit system |

Each log stream also supports [log forwarding](/observability/log-forwarding). Allowed `retentionDays` values: 1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1827, or 3653.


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
    resources: { bastion }
  };
});
```


The current CLI sets retention to 365 days for any explicit `retentionDays` value. Omit it for the defaults above, or set `disabled: true` to skip a log type. Check `RetentionInDays` in the output of [`stacktape synth`](/cli/synth) before relying on a retention policy.

## Examples

### Bastion with database tooling

A bastion configured with startup commands to install database clients. After deployment, use [`bastion shell`](/cli/bastion-session) to connect and run `psql` or `redis-cli` against private resources, or use [`bastion tunnel`](/cli/bastion-tunnel) to map remote endpoints to local ports for GUI tools.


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
    resources: { bastion }
  };
});
```


### Bastion with compliance logging

This example requests 7 days for `messages` and 731 days for `secure` and `audit`. The current CLI generates 365 days for all three log groups.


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
    resources: { bastion }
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

The bastion runs one EC2 instance while the stage is awake. Budget about $7.50 per month for continuous `t3.micro` compute, plus storage, networking, and logging charges. A sleeping stage stops the bastion.

### Can I connect a database GUI to a private database?

Yes. Run [`bastion tunnel`](/cli/bastion-tunnel) to forward the private database endpoint to a local port, then point pgAdmin, DBeaver, TablePlus, or DataGrip at `localhost`.

### What happens if I change the startup commands?

Changing `runCommandsAtLaunch` replaces the EC2 instance on the next deploy, wiping any files stored on the old instance. Keep the bastion ephemeral rather than storing data on it.

### Can I run database migrations through a bastion?

Yes. A `bastion-script` runs migration commands directly on the bastion inside your VPC. A `local-script-with-bastion-tunneling` runs locally while tunneling private VPC connections through the bastion, rewriting `connectTo` connection details to the local tunnel ports. Configure both in [`scripts`](/configuration/hooks-and-scripts) and attach them to lifecycle hooks.

### What's the difference between bastion shell and bastion tunnel?

[`bastion shell`](/cli/bastion-session) opens an interactive shell on the bastion itself, similar to SSH. [`bastion tunnel`](/cli/bastion-tunnel) forwards a remote resource's port to your machine so local applications and GUIs can connect to it.

### What resources can I tunnel to?

[`bastion tunnel`](/cli/bastion-tunnel) supports [relational databases](/resources/databases/relational-database), [Redis caches](/resources/databases/redis), [MongoDB Atlas clusters](/resources/databases/mongodb-atlas), [application load balancers](/resources/networking/application-load-balancer), and [private services](/resources/compute/private-service) fronted by an application load balancer. If a target has multiple endpoints (such as writer and reader nodes or read replicas), all of them are tunneled automatically.

### Bastion host vs VPN — which should I use?

Use a bastion for occasional shell access or port forwarding without managing SSH keys. A VPN (AWS Client VPN, OpenVPN, WireGuard) gives full network-level VPC access, which fits teams that need always-on access for many engineers or arbitrary traffic routing into the VPC.
