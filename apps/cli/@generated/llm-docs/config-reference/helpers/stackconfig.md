# StackConfig API Reference

## TypeScript definition

```typescript
import type { CloudformationTag, NatSettings, SpendProtection, StackOutput, StageSleep, TracingOptions, VpcSettings } from 'stacktape';

type StackConfig = {
  /** Stop saving stack info to a local file after each deployment. */
  disableStackInfoSaving?: boolean;
  /** NAT: outbound internet for workloads in the private subnets. */
  nat?: StackConfigNat;
  /** Custom values to display and save after each deployment. */
  outputs?: Array<StackOutput>;
  /** Stops this stage when nobody needs it, and starts it again. */
  sleep?: StackConfigSleep;
  /** Alerts when a resource of this stage spends far above its own normal, and can stop the cause when it can be
stopped without losing work.

Every five minutes a small function in the stack estimates what each function, container service, Aurora
Serverless database, on-demand DynamoDB table, HTTP API, log group, NAT gateway and CDN spends an hour, from
CloudWatch metrics and list prices. When one spends far above its normal for two five-minute windows in a row,
you get an alert, usually 10 to 20 minutes after it started. It goes to the Stacktape Console and to the channels
of your organization-wide alarms.

It does not put a bound on your bill. It sees only the meters listed above, the estimate leaves some charges out,
and an alert comes minutes after the spending started.

The monitoring itself costs money: about $0.09 a month for each metric it reads (three per function), plus about
$0.45 a month for the stack. A stack with 20 functions costs about $6 a month. The deploy prints the estimate for
your stack. */
  spendProtection?: SpendProtection;
  /** Directory for the stack info JSON file. */
  stackInfoDirectory?: string;
  /** Explicitly classifies this stack's stage as production or not.

The classification drives everything that treats production differently: error-tracking
incidents (every production error group enters the incident queue), the stricter
delete-production permission, deploy gates, AI remediation autonomy limits, and the severity
of security findings (a database reachable from the internet is `HIGH` in production and `LOW`
elsewhere; production-only findings such as missing deletion protection are listed by
`stacktape validate` but not reported for other stages).

When omitted, the type chosen when the stage was created in the Stacktape Console decides.
Without either, Stacktape infers it from the stage name: `prod`, `production`, `prd`, and `live`
(case-insensitive, including segmented variants like `prod-eu` or `client-a-prod` and numbered
ones like `prod2`) count as production, while names carrying a rehearsal marker (`pre-prod`,
`prod-test`, `staging-live`) do not. Set it explicitly when your naming does not follow those
conventions.

In YAML, a type written here also decides `$IsProd()` and `$IfProd()`. In TypeScript, `isProd` goes by the stage
name only, because the config function runs before this value is known.

This is a per-stage classification: with a TypeScript config, branch on the `stage` argument
to return different values for different stages. */
  stageType?: "non-production" | "production";
  /** Tags applied to every AWS resource in this stack. */
  tags?: Array<CloudformationTag>;
  /** Stack-wide distributed tracing default. */
  tracing?: TracingOptions;
  /** VPC configuration: the shared non-production network, or an existing VPC to reuse. */
  vpc?: VpcSettings;
};

/** Union choices used by the properties above. */
type StackConfigNat =
  | NatSettings
  | "ec2" | "gateway" | "ha-ec2";

type StackConfigSleep =
  | StageSleep
  | false;
```

## Property: `disableStackInfoSaving`

- Required: no
- Type: `boolean`
- Default: `false`

Stop saving stack info to a local file after each deployment.

By default, Stacktape saves resource details and custom outputs to
`.stacktape-stack-info/{stackName}.json` after every deploy.

## Property: `nat`

- Required: no
- Type: `NatSettings | "ec2" | "gateway" | "ha-ec2"`

NAT: outbound internet for workloads in the private subnets.

Who uses it:

container workloads with `usePrivateSubnetsWithNAT: true` (they cannot run without it, so setting that flag
requires `nat`);
Lambda functions with `joinDefaultVpc: true`, which have no internet access at all until `nat` is set;
AgentCore runtimes that connect to VPC-only resources.

Pick `ec2` (one small instance, ~$7/month, no failover), `ha-ec2` (one instance per availability zone with
automatic failover, ~$7/month per zone) or `gateway` (AWS-managed NAT Gateways, ~$32/month per zone plus
$0.045 per GB). Switching between kinds keeps the VPC and subnets, but the public IPs change.

With `vpc.reuseVpc`, the reused VPC's own NAT is used and this setting creates nothing; set it to any kind to
place this stack's VPC functions in the reused VPC's private subnets.

Choices:
- `NatSettings` (`NatSettings`). Properties: `type: string: "ec2" | "gateway" | "ha-ec2"`, `instanceSize?: string`, `availabilityZones?: number: 2 | 3`.
- `"ec2" | "gateway" | "ha-ec2"`

## Property: `outputs`

- Required: no
- Type: `Array<StackOutput>`

Custom values to display and save after each deployment.

Use outputs to surface dynamic values like API URLs, database endpoints, or resource ARNs
that are only known after deployment. Outputs are:

Printed in the terminal after deploy
Saved to the stack info JSON file
Optionally exported for cross-stack references (via `export: true`)

## Property: `sleep`

- Required: no
- Type: `StageSleep | false`

Stops this stage when nobody needs it, and starts it again.

For stages that are not production: a staging or test stage usually runs all night and all weekend for nobody.
With `awakeHours`, Stacktape stops the stage's containers, databases, NAT instances and bastion outside those
hours and starts them again in time. With `whenIdle`, it sleeps when nobody uses it and wakes when someone opens
its address or work arrives in a worker's queue. Without either, the stage sleeps and wakes only when you say so:
`stacktape stage sleep`, `stacktape stage wake`, or the buttons in the Stacktape Console.

**What stops:**

Containers on Fargate with rolling updates (`web-service`, `private-service`, `worker-service`,
`multi-container-workload`): their tasks go to 0.
Databases: an Aurora Serverless v2 database with `minCapacity: 0` (the default) pauses by itself once nothing
is connected. Other Aurora clusters and RDS instances are stopped.
The stage's own NAT instances (`nat: ec2` or `ha-ec2`) and its bastion.

**What keeps running and keeps billing:** load balancers, NAT gateways, Redis, OpenSearch, containers on EC2
or with `deployment` (blue/green), a database with read replicas, the storage and backups of a stopped database,
and everything billed by use. A sleeping stage costs less, not nothing. `stacktape stage status` lists what
still bills.

**Functions keep working.** Functions, schedules and queue triggers are not stopped. A function that runs
while the stage sleeps and needs a stopped database fails: list it in `keepAwake`.

**Queues.** A queue that a sleeping worker reads must keep messages for at least an hour, or the worker must be in
`keepAwake`: a message waits up to 5 minutes for the check and a few more while the stage wakes.

**Deploys.** A deploy, rollback or delete wakes the stage first and says so. After a wake by a deploy or by
hand, the stage stays awake for 2 hours, then follows `awakeHours` again.

Only a stage that is clearly not production sleeps: `stageType: non-production`, a stage created as
non-production in the Console, or a stage name such as `staging`, `dev`, `test` or `pr-123`. A name that says
nothing (for example `main`) counts as production. A production stage ignores `sleep` and stays awake, so one
config can deploy both staging and production.

**Previews.** A preview deploy (`stacktape deploy --preview`, and every pull-request deploy of the Stacktape
Console) gets `whenIdle: true` unless the config sets `whenIdle` itself. `sleep: false` turns sleep off, also for
previews.

Choices:
- `StageSleep` (`StageSleep`). Properties: `awakeHours?: StageSleepAwakeHours`, `whenIdle?: StageSleepWhenIdle | boolean`, `keepAwake?: Array<string>`.
- `false`

## Property: `spendProtection`

- Required: no
- Type: `SpendProtection`

Alerts when a resource of this stage spends far above its own normal, and can stop the cause when it can be
stopped without losing work.

Every five minutes a small function in the stack estimates what each function, container service, Aurora
Serverless database, on-demand DynamoDB table, HTTP API, log group, NAT gateway and CDN spends an hour, from
CloudWatch metrics and list prices. When one spends far above its normal for two five-minute windows in a row,
you get an alert, usually 10 to 20 minutes after it started. It goes to the Stacktape Console and to the channels
of your organization-wide alarms.

It does not put a bound on your bill. It sees only the meters listed above, the estimate leaves some charges out,
and an alert comes minutes after the spending started.

The monitoring itself costs money: about $0.09 a month for each metric it reads (three per function), plus about
$0.45 a month for the stack. A stack with 20 functions costs about $6 a month. The deploy prints the estimate for
your stack.

## Property: `stackInfoDirectory`

- Required: no
- Type: `string`
- Default: `.stacktape-stack-info/`

Directory for the stack info JSON file.

Relative to the project root.

## Property: `stageType`

- Required: no
- Type: `string: "non-production" | "production"`

Explicitly classifies this stack's stage as production or not.

The classification drives everything that treats production differently: error-tracking
incidents (every production error group enters the incident queue), the stricter
delete-production permission, deploy gates, AI remediation autonomy limits, and the severity
of security findings (a database reachable from the internet is `HIGH` in production and `LOW`
elsewhere; production-only findings such as missing deletion protection are listed by
`stacktape validate` but not reported for other stages).

When omitted, the type chosen when the stage was created in the Stacktape Console decides.
Without either, Stacktape infers it from the stage name: `prod`, `production`, `prd`, and `live`
(case-insensitive, including segmented variants like `prod-eu` or `client-a-prod` and numbered
ones like `prod2`) count as production, while names carrying a rehearsal marker (`pre-prod`,
`prod-test`, `staging-live`) do not. Set it explicitly when your naming does not follow those
conventions.

In YAML, a type written here also decides `$IsProd()` and `$IfProd()`. In TypeScript, `isProd` goes by the stage
name only, because the config function runs before this value is known.

This is a per-stage classification: with a TypeScript config, branch on the `stage` argument
to return different values for different stages.

## Property: `tags`

- Required: no
- Type: `Array<CloudformationTag>`

Tags applied to every AWS resource in this stack.

Useful for cost tracking, access control, and organization. Stacktape automatically
adds `projectName`, `stage`, and `stackName` tags — your custom tags are merged on top.

Max 45 tags.

## Property: `tracing`

- Required: no
- Type: `TracingOptions`

Stack-wide distributed tracing default.

Applies to every resource in the stack that supports tracing. Individual resources can override
it with their own `tracing` property (`false` opts a resource out). Enabling tracing requires no
code changes for Lambda-based resources — Stacktape attaches the OpenTelemetry instrumentation
automatically.

## Property: `vpc`

- Required: no
- Type: `VpcSettings`

VPC configuration: the shared non-production network, or an existing VPC to reuse.
