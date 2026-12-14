# Resource Limit Guardrails

Resource limit guardrails cap Lambda and container sizing, ban unapproved resource types, and limit how many Stacktape resources a stack can declare. Configure them in the Console under **Security → Guardrails** (**Resource limits** and **Database restrictions** sections), scoped to **Production stages** or **Every stage**.


| Console rule | Fields | Allowed range | Applies to |
|---|---|---|---|
| [Function memory limit](#function-memory-limit) | **Max memory** (MB) | `128`–`10,240` | [Lambda](/resources/compute/lambda-function) and [edge functions](/resources/compute/edge-function) |
| [Function timeout limit](#function-timeout-limit) | **Max timeout** (seconds) | `1`–`900` | Lambda and edge functions |
| [Container resource limit](#container-resource-limit) | **Max vCPU**, **Max memory** (MB) | `>0`–`192` vCPU; `1`–`786,432` MB | `web-service`, `private-service`, `worker-service`, `multi-container-workload` |
| [Stacktape resource count limit](#resource-count-limit) | **Max resources per stack** | `1`–`10,000` | Declared Stacktape resources per stack |
| [Blocked resource types](#resource-type-restriction) | **Blocked resource types** | Any resource type | Any Stacktape resource type |

For the first three sizing limits, the Console previews which deployed stacks currently exceed the value you type based on their last reported sizes. These are configuration caps, not spend caps; use [alarms](/observability/alarms) and [budgets](/managing-costs/budgets) for runtime usage and spend alerts.

## Function memory limit

**Function memory limit** (`function-memory-limit`) caps `memory` (in MB) on every Lambda and edge function. When `memory` is omitted in config, the rule checks the default: `1024 MB` for a regular function and `128 MB` for an edge function (so a `512 MB` cap blocks a regular function using the default).

A cap of `2048 MB` or `3008 MB` catches accidental `10240 MB` typos while leaving room for heavier work. AWS Lambda allocates CPU proportionally to memory (`1,769 MB` equals 1 full vCPU), so higher memory can sometimes lower total duration cost.

## Function timeout limit

**Function timeout limit** (`function-timeout-limit`) caps `timeout` (in seconds) on every Lambda and edge function. When omitted, it checks the default: `20s` for a regular function and `3s` for an edge function (keep the limit at `20` or higher if functions rely on the default).

A `30`–`60` second ceiling fits most APIs and event handlers; work running several minutes usually belongs in a [worker service](/resources/compute/worker-service) or [batch job](/resources/compute/batch-job).

## Container resource limit

**Container resource limit** (`container-resource-limit`) caps configured `resources.cpu` (**Max vCPU**) and `resources.memory` (**Max memory**, in MB) on container workloads. You can set one limit or both.

For EC2-backed containers using `instanceTypes`, the guardrail skips whichever field is omitted and does not infer CPU or memory from the EC2 instance class. On AWS Fargate, where vCPU and memory drive per-second cost, capping around `4` vCPU and `8192 MB` covers most APIs and workers while catching accidental large allocations.

## Resource type restriction

**Blocked resource types** (`resource-type-restriction`, under **Database restrictions** in the Console) bans any selected Stacktape resource type (for example, `open-search-domain`, `redis`, or `batch-job`). Legacy rules listing `redis-cluster` continue to block `redis`. Use this to stop teams from adding unapproved managed services or to enforce serverless-only stacks.

## Resource count limit

**Stacktape resource count limit** (`resource-count-limit`) caps declared Stacktape resources in one stack via **Max resources per stack**. The count includes resources Stacktape adds for self-hosted Convex (its buckets and container workloads) and excludes synthesized CloudFormation resources. Setting `20`–`30` keeps stacks modular and limits deploy blast radius.

## When a limit blocks a deploy

The CLI stops before touching AWS and names the guardrail and the resource that exceeded it (or the stack's count and ceiling for resource count). Lower the value in `stacktape.ts` and redeploy, or ask an Owner or Admin to raise the limit under **Security → Guardrails**. See [Guardrails overview](/guardrails/overview) for all 18 rules.

## FAQ

### Will a guardrail block functions that don't set memory or timeout explicitly?

Yes, if the limit is below the resource's default. Regular Lambda functions default to `1024 MB` and `20s`; edge functions default to `128 MB` and `3s`.

### Do sizing guardrails cap my AWS spend?

No. They prevent oversized allocations at deploy time, but don't track traffic volume or monthly spend. Higher Lambda memory can even lower duration cost on CPU-bound code. Use [budgets](/managing-costs/budgets) and [alarms](/observability/alarms) for runtime spend and usage alerts.

### How does the resource count limit relate to AWS CloudFormation limits?

It counts declared Stacktape resources, not synthesized CloudFormation resources, so it does not guarantee staying under CloudFormation's own quota. CloudFormation template validation checks AWS limits separately.
