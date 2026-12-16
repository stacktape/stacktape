# cost

For ongoing spend tracking and savings controls in the Console, open **Costs → AWS spend** and **Costs → Savings**. Use `stacktape cost` from your terminal to scan deployed stacks in a region for verified AWS cost savings and exact config edits.

A finding includes a dollar saving and a config edit only when the CLI can verify the change is safe and saves the stated amount. Everything else appears under **Worth a look** without an amount.

The scan runs on your machine with your own AWS credentials. The rules that turn it into findings run on Stacktape's servers, so you need to be [signed in](#sign-in) to a free Stacktape account.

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
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## Sign in

Sign in with [`stacktape login`](/cli/login), or set `STACKTAPE_API_KEY` in CI. The Free plan is enough, any role in the organization can run the command, and it doesn't need a connected AWS account. Without a sign-in, the command stops before it reads anything in AWS.

The scan uses your local AWS credentials (`--profile`, `AWS_PROFILE`, or environment credentials) and does not take `--aws-account`. It sends only a fixed list of AWS read calls and blocks any write or unlisted read before sending.

If the Stacktape API can't be reached, or doesn't support the check of your CLI version, the command fails and says that your stages were not checked. It never reports "nothing to change" when the rules didn't run.

## What it reads, and what that costs

For each stack, the scan reads CloudFormation resources, compute/database/bastion sizes, deployment and RDS event history, the last deployed config, and 14 days of hourly CloudWatch metrics (plus eligible RDS instance classes, storage bandwidth, and short-pause resize eligibility when evaluating a smaller database class).

AWS bills CloudWatch metric reads at **$0.01 per 1,000 metrics**. A typical stage reads 30 to 100 metrics (a fraction of a cent). All estimates use bundled AWS list prices (30-day month, dated in the output) and exclude credits, Savings Plans, Reserved Instances, and other regions or accounts.

## What it sends to Stacktape

For each stage, the command sends only what the rules read:

- **Stage:** AWS account ID, region, stack, project and stage names, stack ID, deployment version, creation and last update time, whether it's a production or preview stage, and its sleep settings.
- **Services, databases, and functions:** names, types, AWS identifiers, size, architecture, scaling, database engine, storage, standby and deletion protection, the smaller database classes AWS offers, and how long each has had its current size.
- **Network:** names or IDs, types, and creation dates of NAT gateways and instances, bastions, load balancers, and HTTP APIs.
- **Log groups:** name, retention, and stored size. Never a log line.
- **Connections:** which resources connect to which, what stays awake during sleep, which resources work without a request, and which entry points the scan couldn't read.
- **Metrics:** 14 days of hourly values, such as CPU, memory, connections, and requests.
- **Prices:** the AWS list prices the rules need, and the stage's cost line by line.

It never sends environment values, secrets, tag values, the text of your config, or AWS API responses. The API refuses any field that isn't on this list, and Stacktape doesn't store what was sent.

The command also reads your organization's stage types and connected AWS accounts from the Console. When the total counts every charge, it sends your organization ID, the scanned AWS account ID, and the total monthly saving to estimate your Stacktape fee. [Usage telemetry](/without-an-account/overview#telemetry) records that the command ran, unless you turned it off.

## What the output shows

For each stage:

1. **Summary line:** current monthly estimate, count and combined monthly saving of priced changes, and count of **Worth a look** items.
2. **Changes (largest saving first):** evidence, warnings, and exact config edits. Stage-only changes (`stageScoped`) show TypeScript stage conditions (for example `multiAz: stage === 'staging' ? false : true`); YAML configs affect every stage deploying that file, so use a separate config file for that stage.
3. **Worth a look:** findings requiring human judgment, with no dollar total (may include an "up to" list-price ceiling, such as arm64).
4. **Not checked yet:** rules waiting for more metric history, showing days required vs observed.
5. **Monthly estimate:** fixed config cost plus 14-day observed usage rates (NAT data, function duration/requests, logs). Unmeasured per-use charges (HTTP API, SQS, S3 storage) are named and the total reads "at least". If a fixed charge has no price or deployed state drifted from config (such as grown storage or out-of-band resize), cost is marked unknown with the reason.

Then **totals**: overlapping changes on the same resource are applied together and priced once so savings are never double-counted. A saving never exceeds the current cost of what it changes. If any stage cost is unknown, no total is shown; if unmeasured per-use charges remain, totals read `"from $X a month"` with a **Not counted** line and the fee estimate is withheld.

### The Stacktape fee

When your role can see billing and you scan a connected AWS account with a reported billing month, the fee line estimates your actual plan fee before and after the priced savings (including custom terms/waivers; Enterprise plans get no amount). Otherwise, it shows a published-rate what-if (Free up to $200/month managed AWS spend; Flexible rate bands above $200, computed on both sides since lower spend can cross a band boundary):

- **Already paying the fee:** `(AWS + fee now) − (AWS + fee after)`.
- **Not paying Stacktape yet:** `AWS now − (AWS + new fee after)`. When the fee exceeds the AWS saving, the output says so.

## Production and non-production stages

Non-production-only savings require the stage to be positively non-production, resolved in order:

1. `stackConfig.stageType` in the deployed config.
2. The stage type set in the Console, when the scanned AWS account is connected to your organization.
3. The stage name, if it uses only non-production words (`dev`, `staging`, `test`, `pr-12`, etc.).

Unrecognized names (`main`, `acme`) or unreadable configs default to production. The output notes what determined the type.

## Findings

Changes are offered only when your installed Stacktape version accepts the exact config option and value; newer options show under **Worth a look** until you upgrade. Missing metrics are treated as unknown, never zero.

| Finding | Priced edit when | Otherwise |
|---|---|---|
| Non-production stage runs all day | All entry points found with 7 days of requests (CloudFront, REST/WebSocket/AppSync APIs, function URLs and NLBs can't be read), no background-only work, and `sleep` supported. Edit: `stackConfig.sleep.awakeHours` (UTC), accounting for wake/sleep overhead (10 min, or 19 min with a database) and sleep check cost. Excludes `keepAwake`, connected resources, EC2 services, storage, LBs, NAT gateways, and Aurora storage. | Worth a look with reason. Skipped on production, unknown type, or already-sleeping stages. |
| Oversized Fargate service | Single task without autoscaling, 7 days at current size with 90% hourly CPU coverage, and a smaller CPU supports the same memory while keeping peak CPU under 70%. Edit: `cpu`. | None (memory isn't resized because ECS doesn't record peak memory). |
| Oversized EC2 container instances | Never priced. | Worth a look when cluster CPU and memory stay under 40%. |
| Oversized database | PostgreSQL, MySQL, or MariaDB without read replicas, 7 days at current class, smaller same-family class fits CPU &lt; 60%, ≥ 25% free memory, connections &lt; 50% default limit, IOPS/throughput &lt; 70% baseline, and `db.t` hourly CPU at baseline. Notes whether [`database resize`](/cli/database-resize) uses a ~15 s pause or ~2 min plain resize. Edit: `instanceSize`. | Worth a look for Aurora or when only CPU, memory, and connections could be checked. |
| Provisioned Aurora → Serverless v2 | Never priced. | Worth a look with break-even capacity. |
| Non-production service not on Spot | Never priced (AWS publishes no Spot price; shows AWS's "up to about 70% less"). Edit: `useSpotInstances` on rolling x86 Fargate services. | None. |
| Low-traffic NAT gateway | Stacktape-managed NAT gateways ≥ 7 days old with complete hourly peaks under `t4g.nano` limits (5 Gbit/s burst, ≤ 16 Mbit/s sustained hourly peak, ≤ 65,536 connections; shorter bursts don't show in CloudWatch). Includes instance IP, disk, and failover check. Edit: `stackConfig.nat: ha-ec2`. | Worth a look with peak throughput and connections. |
| Multi-AZ database standby outside prod | Plain RDS with known Multi-AZ and Single-AZ prices. Edit: `multiAz: false`. | None. |
| Long log retention | Never priced. | Worth a look above 14 days (non-prod) or 90 days (prod). |
| x86 workload on arm64 | Never priced. | Worth a look with list-price ceiling ("up to $X/month"). |
| Idle load balancer | Never priced. | Worth a look after 14 days with zero responses (including redirects and 4xx/5xx). |
| Stale preview stage | Never priced. | Worth a look after 14 days without a deploy on a verified preview stage (a `pr-12` name alone isn't enough). |
| Protected database on a preview stage | Never priced. | Worth a look on verified preview stages only. |

**Stages that already sleep:** `awakeHours` stages price stoppable resources only for awake hours (adding `afterMinutes` per window if `whenIdle` is also set). Stages using only `whenIdle` or manual sleep count a full month ("if always awake") and skip database standby pricing. Scanning a sleeping stage still prices its configured awake capacity.

## Agent mode

With `--agent`, outputs JSON (`schemaVersion: "stacktape.cost.v1"`):

- **Stage fields:** `moneyFields` documents every dollar field; `knownMonthlyUsd` (`null` with `unknownBecause`, or lower bound when `lowerBound: true` + `notMeasured`); `assumes` (`schedule`, `from-schedule`, `if-always-awake`, or `none`); `notCheckedYet` (`minimumDays` vs `observedDays`).
- **Totals & fee:** `totals.sleep` (`none`, `some`, `all`), `totals.assumes`, `totals.kind` (`exact`, `from`, `unknown`); `fee.kind` is `withheld` when totals are incomplete, `plan-estimate` (`estimatedFeeUsd` / `estimatedFeeAfterUsd`, not charges) when estimated from Console billing, or `what-if` with `fee.note` and `fee.label`.
- **Findings:** each has a stable `key`, `evidence`, `warnings`, and `risk`. `kind: "change"` includes ordered `edits` (`path`, `expect`, `set`). Apply all edits together only when every `expect` matches, and scope `stageScoped: true` edits in TypeScript. `kind: "investigate"` has no edits or dollar total, and may include `savingUpTo` (`basis: "list-price"` with `monthlyUsd`, or `basis: "aws-stated-maximum"` with `percent`).

The command never edits files automatically: you or a coding agent apply the suggested changes.

## Related commands

- [`stack list`](/cli/info-stacks): list the stacks in a region.
- [`deploy`](/cli/deploy): apply the config changes.
