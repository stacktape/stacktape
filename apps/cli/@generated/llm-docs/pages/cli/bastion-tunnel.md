# bastion tunnel

`stacktape bastion tunnel` forwards local ports through a deployed [bastion host](/resources/security/bastion-host) over AWS SSM Session Manager so local tools (database GUIs, `redis-cli`, HTTP clients) can reach private VPC resources without public endpoints or SSH keys.

## Usage

```bash
stacktape bastion tunnel myDatabase --stage prod --region eu-west-1
```

The command prints each open `127.0.0.1:<port>` tunnel and stays running until you press `Ctrl+C` (or until the SSM session closes, in which case it exits with `SSM_TUNNEL_CLOSED`). Your stack must include a [bastion](/resources/security/bastion-host) resource, and both the bastion and target resource must be awake if the stage uses sleep.

## Important flags

- **`<resource-name>`** (required positional): the target resource name from your Stacktape configuration.
- **`--bastion-resource`**: picks which bastion to tunnel through when your stack defines more than one.
- **`--local-tunneling-port`**: sets the starting local port. When omitted, Stacktape picks available ports automatically. If a resource resolves to multiple endpoints (such as primary and reader endpoints), Stacktape opens one session per endpoint and prints each local port.

## Flags reference


## CLI Options: `stacktape bastion tunnel`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--resource-name (positional 1)` | yes | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `--bastion-resource` | no | `string` | Bastion Resource Name — The name of the bastion resource as defined in your Stacktape configuration. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--local-tunneling-port` | no | `number` | Local Tunneling Port — Specifies the local port for tunneling when using the `bastion tunnel` command. If not specified, Stacktape automatically selects an available port. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Supported resource types

| Resource type | Notes |
|---|---|
| [relational-database](/resources/databases/relational-database) | Tunnels to the database's primary endpoint and any reader or read replica endpoints. |
| [redis](/resources/databases/redis) | Tunnels to the Redis cluster's primary (and reader, if present) endpoints. |
| [application-load-balancer](/resources/networking/application-load-balancer) | Tunnels to the load balancer's listener ports. |
| [private-service](/resources/compute/private-service) | Tunnels through the private service's nested load balancer (fails if the service has no nested load balancer). |

Targeting any other resource type fails with an unsupported-target error.

## Examples

### Tunnel to a relational database

```bash
stacktape bastion tunnel myDatabase --stage prod --region eu-west-1
```

The primary endpoint prints as `- myDatabase primary --> 127.0.0.1:<port>`. Point your database GUI (pgAdmin, DataGrip, DBeaver) at `127.0.0.1` and the printed port with your normal database credentials.

### Tunnel on a specific local port

Pin the starting local port so saved database connections stay stable across sessions:

```bash
stacktape bastion tunnel myDatabase --stage prod --region eu-west-1 --local-tunneling-port 5433
```

### Tunnel to a Redis cache

```bash
stacktape bastion tunnel myRedis --stage prod --region eu-west-1
```

### Tunnel to a private service

```bash
stacktape bastion tunnel myPrivateApi --stage prod --region eu-west-1
```

### Specify which bastion to use

```bash
stacktape bastion tunnel myDatabase --stage prod --region eu-west-1 --bastion-resource devBastion
```

## How tunneling works

Stacktape looks up the target and bastion in the deployed stack. If stage sleep stopped either resource, the CLI offers to wake the stage in a terminal. In a script, run [`stage wake`](/cli/stage-wake) if you get `STAGE_ASLEEP`. Stacktape opens one SSM session per endpoint and closes all sessions when you press `Ctrl+C`.


> **Info:** The tunnel uses AWS SSM Session Manager under the hood, through AWS's [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html). You do not install it yourself. The Windows installer includes it; on Linux and macOS, the first command that needs it downloads the version Stacktape pins from AWS, checks its SHA-256 against the checksum that Stacktape release pins, and keeps it under `~/.stacktape/tools` for later commands. On a machine without internet access, place the plugin there beforehand: when the download fails, the error names the URL, the expected checksum and the exact path.


## FAQ

### Do I need SSH keys to use bastion tunnel?

No. Port forwarding runs over AWS SSM Session Manager, and Stacktape manages the Session Manager plugin automatically (see [How tunneling works](#how-tunneling-works)).

### How do I connect a database GUI through the tunnel?

Set the host to `127.0.0.1` and the port to the local port printed by `bastion tunnel`. Keep your normal database username, password, and database name.

### Why does my private service tunnel fail?

Tunneling to a [private service](/resources/compute/private-service) requires a nested load balancer on that service. If it has none, the command fails.

### Can I run multiple tunnels at the same time?

Yes. Run each `bastion tunnel` in its own terminal, passing different `--local-tunneling-port` values (or omitting the flag so Stacktape picks free ports).

### Can I tunnel to a publicly accessible database?

You can, though if the database already has a public endpoint, connecting directly is simpler.

## Related commands

- [`bastion shell`](/cli/bastion-session): open an interactive shell on the bastion host.
- [`query sql`](/cli/query-sql): run read-only SQL queries against a deployed database (supports `--bastion-resource`).
- [`query redis`](/cli/query-redis): query a deployed Redis cache (supports `--bastion-resource`).
