# dev network

Shows or deletes the shared dev network in an AWS account and region.

The first [`stacktape dev`](/cli/dev) that needs it creates one dev network per account and region: a VPC with a small EC2 instance (the **dev box**). Deployed dev Lambda functions reach your local databases and the internet through this box; see [Connecting to local databases](/local-development/debugging-lambda-functions#connecting-to-local-databases).

## Usage

```bash
stacktape dev network --region eu-west-1
```

Shows the dev box status, active `stacktape dev` sessions, dev functions in the network, and stages holding relay ports:

```text
Dev network stacktape-dev-network in eu-west-1 (VPC vpc-0a1b2c3d4e5f60718)
  Dev box: i-0123456789abcdef0, running (about $0.01 per hour; it stops itself 30 minutes after the last session)
  Dev sessions (stage: who runs it, since when):
    shop-dev-jane: Jane Doe (jane-laptop, ~/projects/shop), since 10/24/2026, 9:12:40 AM (1 h 5 min)
  Dev functions in the network: shop-dev-jane-api, shop-dev-jane-worker
  Stacks with relay ports: shop-dev-jane
```

Session details come from the running dev box. A stopped box has no sessions and isn't started just to query. A box that just started may not respond for about a minute, in which case sessions show as unknown with a reason.

With `--agent`, output is JSON: `sessions` contains `{ stack, holder, since }` (ISO timestamp), or `null` with `sessionsUnknownReason` if the box did not answer.

## Who can reach the tunnels

The dev network is shared across the AWS account and region. Any dev function in it can connect to any developer's open tunnel ports while their `stacktape dev` runs. Local DynamoDB and OpenSearch have no password, and local Redis has one only if `defaultUserPassword` is set. Use separate AWS accounts if developers must not reach each other's local databases.

## Deleting the dev network

```bash
stacktape dev network delete --region eu-west-1
```

Delete all dev stages using the network first with [`stacktape delete --stage <stage>`](/cli/delete). While dev functions remain in the network, deletion refuses and lists them because their network interfaces lock the subnets.

Deletion takes about 2 minutes (or up to ~20 minutes if dev functions were just deleted, while AWS releases their network interfaces) and also removes relay port leases. Pass `--yes` outside a terminal or with `--json` to skip confirmation. The next `stacktape dev` that needs a dev network recreates it.

Deletion also refuses while:

- A `stacktape dev` session is active (or a newly started box cannot answer yet). Pass `--force` to delete anyway and disconnect those sessions.
- Another `stacktape dev` is creating or updating the network. Retry after CloudFormation finishes.
- [`stacktape tunnel --websockets`](/cli/tunnel#websockets) tunnels use it. Delete them first with `stacktape tunnel delete` (adds ~8 minutes for CloudFront gateway cleanup).
- Dev stages hold `stacktape dev --public --websockets` URLs on the network. Delete those stages first, or run `stacktape dev --public <names> --websockets false --yes` to move their URLs off the network.

A `stacktape dev` started during deletion waits for it to finish, then creates a new network.

### When creating the network failed

Because the first `stacktape dev` deploys its stage before the network stack finishes, a network creation failure can leave the network stuck in `DELETE_FAILED` while stage functions hold its subnets. To recover:

1. Delete every dev stage using the network with [`stacktape delete --stage <stage>`](/cli/delete).
2. Wait a few minutes for Lambda to release the deleted functions' network interfaces.
3. Run `stacktape dev network delete` (add `--yes` in scripts).
4. Run `stacktape dev` again to create a new network.

## Flags reference


## CLI Options: `stacktape dev network`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## CLI Options: `stacktape dev network delete`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `-y, --yes` | no | `boolean` | Auto-Confirm Operation — Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask. Without a terminal to ask in (CI, `--agent`, machine-readable output), such an operation fails with `CONFIRMATION_REQUIRED` unless this flag is set. `--agent` does not confirm anything. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `--force` | no | `boolean` | Force — Deletes the dev network even while `stacktape dev` sessions use it, or when the command cannot check for them. Those sessions lose their connection to deployed functions. Dev functions still in the network block the deletion even with this flag. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## Related commands

- [`dev`](/cli/dev): start dev mode, which creates the dev network on first use.
- [`delete`](/cli/delete): delete a dev stage before deleting the network.
