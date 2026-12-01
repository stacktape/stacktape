# cost

The `cost` command reads your deployed stages and lists ways to lower their AWS cost. Each finding says what was seen, what it would save at AWS list prices, what could go wrong, and the exact config change. It only reads: it changes nothing in your account and uploads nothing.

It runs with your own AWS credentials and needs no Stacktape account.

## Usage

```bash
# every Stacktape stack in the region
stacktape cost --region eu-west-1

# one stage
stacktape cost --region eu-west-1 --stage dev --project my-app
```

## API reference


## CLI Options: `stacktape cost`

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


## What it reads, and what that costs

For each stack the command reads its resources from CloudFormation, the sizes of its services, databases and functions, and 14 days of hourly CloudWatch metrics: CPU and memory peaks, database connections and free memory, requests at load balancers and HTTP APIs, bytes through NAT gateways, and log volume.

AWS bills metric reads at $0.01 per 1,000 metrics. A stage with a dozen resources needs about 30 to 100 metrics, so a scan costs a fraction of a cent. The command says this before it starts and prints the number of metrics it read at the end.

Unit prices come from the AWS Price List API, which is free to call. The output shows the date AWS published them.

Only allowlisted values leave the AWS calls: sizes, counts, dates and identifiers. Environment variables, secrets and tags in the describe responses are never copied into the output, logs or telemetry.

## What the output shows

For each stage:

1. **The monthly estimate**, split into what **bills with zero traffic** (running tasks and instances, databases, NAT gateways, load balancers, stored logs) and what **depends on use** (NAT data, function compute time and log ingestion at the rate seen in the last 14 days). Resources the scan cannot price are named.
2. **Changes**, largest saving first. Each has the evidence, the warnings and the config edit.
3. **Worth a look**: things only you can tell are safe, such as moving to arm64 or removing a load balancer that got no requests. They never count towards a total.

Then the **totals**. Savings of findings on the same resource overlap: a sleeping stage, a smaller task and Spot capacity all cut the same compute hours. The total is therefore not the sum of the findings. The command applies the compatible findings together and prices the stage once. When two findings are alternatives for the same thing, only the larger one counts.

All amounts are AWS list prices for the scanned stacks in one region. They do not know about credits, savings plans, reserved capacity, other regions or other accounts.

### The Stacktape fee

The open-source CLI does not know your Stacktape plan, so the fee line is a what-if: "if these stacks were all the AWS spend Stacktape manages for you". It uses the published fee: the Free plan has no fee up to $200 of managed AWS spend a month, and above that Flexible charges one rate on the whole month's spend. A lower bill can fall into a band with a higher rate, so the command computes the fee on both sides.

It then shows two results:

- **Already paying the fee**: AWS plus fee now, minus AWS plus fee after.
- **Not paying Stacktape yet**: AWS now, minus AWS plus the whole new fee after. When the fee is larger than the AWS saving, the command says so. You can apply every change yourself with the open-source CLI for free.

## Production and non-production stages

Some changes are offered only on a stage that is **positively non-production**: sleeping outside working hours, Fargate Spot, and turning off a database standby. A stage counts as non-production when:

- the deployed config sets `stackConfig.stageType: non-production`, or
- its name contains only non-production words, such as `dev`, `staging`, `test` or `pr-12`.

A name that says nothing, such as `main` or `acme`, counts as production. The output names what decided the type of each stage.

## Findings

| Finding | Kind | What it needs |
|---|---|---|
| A non-production stage runs all day | change: `sleep` | 7 days of requests at a load balancer or HTTP API. The proposed hours are in UTC; set your time zone. What keeps billing while asleep is listed. |
| Oversized Fargate service | change: `cpu` and `memory` | One task without scaling (the service metric averages tasks and would hide a peak), 7 days at the current size, 80% of hours with data. |
| EC2 instances of a container workload may be too large | worth a look | Cluster CPU and memory below 40% at their peak. How tasks pack onto hosts cannot be read from metrics. |
| Oversized database | change: `instanceSize` | One instance without replicas, 7 days at the current class. Peak CPU, the lowest free memory and peak connections must all fit the smaller class. Points to `autoResize`. |
| Provisioned Aurora that may be cheaper on Serverless v2 | worth a look | Shows the break-even capacity, not a saving: a provisioned instance reports no capacity units. |
| Non-production service not on Spot | change: `useSpotInstances` | Rolling deployments on Fargate x86. The saving is not estimated: Spot prices change with demand and are not in AWS's price list. |
| NAT gateway with little traffic | change: `nat: 'ec2'` | 7 days of NAT metrics and no hour above 25 Mbit/s. Outbound traffic gets a new IP address, and one NAT instance has no standby; both are stated. A deployed stage is never moved to the shared network, which would need a delete. |
| Database standby on a non-production stage | change: `multiAz: false` | Plain RDS with Multi-AZ on. |
| Long log retention | change: `retentionDays` | 14 days outside production, 90 in production. Saves stored logs only; ingestion is billed when logs arrive and does not change. |
| x86 that may run on arm64 | worth a look | Whether the code runs on arm64 cannot be known from AWS. |
| Load balancer with no requests | worth a look | No requests in 14 days. No traffic does not prove it can go. |
| Preview stage with no deploy for 14 days | worth a look | Code-only deploys do not show in CloudFormation, so check the pull request. |
| Protected database on a preview stage | change: `deletionProtection: false` | Deleting the preview fails while its database is protected. |

A finding needs enough data. With too little, the rule says nothing, or lists the item as worth a look without an amount. It never guesses.

## Agent mode

With `--agent`, the command returns JSON with `schemaVersion: "stacktape.cost.v1"`. Each finding has a stable `key`, its `evidence`, `warnings`, `risk` and ordered `edits`. An edit names the config `path`, the values it `expect`s to find there and the value it `set`s. Apply a finding's edits all together, and only when every `expect` matches the current config. `stageScoped: true` means the change is for that stage only: use a stage condition in a TypeScript config.

There is no automatic fix: a coding agent or you apply the edits.

## Related commands

- [`stack list`](/cli/info-stacks): list the stacks in a region.
- [`deploy`](/cli/deploy): apply the config changes.
