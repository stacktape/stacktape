# Resource Limit Guardrails

Resource limit guardrails cap compute sizing, ban unapproved resource types, and limit how many Stacktape resources a stack can declare. When a [Lambda function](/resources/compute/lambda-function), [edge function](/resources/compute/edge-function), or [container workload](/resources/compute/web-service) exceeds a configured limit, the CLI blocks the operation before deployment.

## How resource limit guardrails work

Resource limit guardrails are configured in the [Stacktape Console](/stacktape-console/console-overview) under your organization settings, not in `stacktape.ts`. Each guardrail on this page can be scoped to **Every stage** (the default) or **Production stages** only.

Guardrails stop non-compliant configurations before deployment. For runtime alerts on memory spikes, timeouts, or spend, use [alarms](/observability/alarms) and [budgets](/managing-costs/budgets). For stage, region, and command policies, see [deployment guardrails](/guardrails/deployment); for all 18 guardrails, see [guardrails overview](/guardrails/overview).

## When to use

- **Sizing ceilings:** prevent accidental over-provisioning of Lambda memory, Fargate vCPU, or container memory across teams sharing an AWS account. These are configuration caps, not spend caps; higher Lambda memory can sometimes lower duration cost.
- **Stack sprawl control:** cap Stacktape resources per stack so applications stay split into manageable projects.
- **Blocking unapproved services:** ban expensive or unreviewed managed services such as `open-search-domain` or `redis` until approved.

## When NOT to use

- **Solo developers or small teams:** if everyone deploying already agrees on sizing, limits add friction without much value.
- **As a replacement for runtime monitoring:** guardrails check config at deploy time and can't detect traffic spikes, memory leaks, or throttling. Use [alarms](/observability/alarms) and [budgets](/managing-costs/budgets) for that.

## Function memory limit

`function-memory-limit` caps `memory` (in MB) on every [Lambda function](/resources/compute/lambda-function) and [edge function](/resources/compute/edge-function) in the stack. If you omit `memory`, the guardrail checks `1024 MB` for a function or `128 MB` for an edge function.

| Property | Type | Range | Description |
|---|---|---|---|
| `maxMemoryMB` | `number` | `128` to `10240` | Maximum memory in MB allowed for any Lambda or edge function |

For example, a `512 MB` limit blocks a regular function with default memory but allows an edge function with default memory.

**When to set this:** Most Lambda workloads run well between `256 MB` and `2048 MB`. A cap of `2048 MB` or `3008 MB` catches accidental `10240 MB` typos while leaving room for heavier tasks like PDF or image processing. AWS Lambda allocates CPU proportionally to memory (`1,769 MB` gives 1 full vCPU).

## Function timeout limit

`function-timeout-limit` caps `timeout` (in seconds) on every [Lambda function](/resources/compute/lambda-function) and [edge function](/resources/compute/edge-function). If you omit `timeout`, the guardrail checks `20s` for a function or `3s` for an edge function.

| Property | Type | Range | Description |
|---|---|---|---|
| `maxTimeoutSeconds` | `number` | `1` to `900` | Maximum timeout in seconds allowed for any Lambda or edge function |

Keep `maxTimeoutSeconds` at `20` or higher if your regular functions rely on the default timeout.

**When to set this:** A `30` to `60` second ceiling fits most HTTP APIs and event handlers. Work that runs for several minutes usually belongs in a [worker service](/resources/compute/worker-service) or [batch job](/resources/compute/batch-job) rather than a 15-minute Lambda function.

## Container resource limit

`container-resource-limit` caps configured vCPU and memory (in MB) on container workloads (`web-service`, `private-service`, `worker-service`, and `multi-container-workload`). You can set either property or both.

| Property | Type | Range | Description |
|---|---|---|---|
| `maxCpu` | `number` | up to `192` | Maximum vCPU allowed per container workload |
| `maxMemoryMB` | `number` | `1` to `786432` | Maximum memory in MB allowed per container workload |

The guardrail checks `resources.cpu` and `resources.memory` when set. For EC2 workloads using `instanceTypes`, it skips each omitted value independently. It doesn't infer CPU or memory from the instance size.

**When to set this:** On AWS Fargate, vCPU and memory determine per-second compute cost. Capping at `4` vCPU and `8192 MB` covers most APIs and workers while catching accidental large allocations.

## Resource type restriction

`resource-type-restriction` blocks any Stacktape resource type listed in `blockedResourceTypes` (for example, `["open-search-domain", "redis"]`). Legacy policies listing `redis-cluster` still block `redis`.

| Property | Type | Description |
|---|---|---|
| `blockedResourceTypes` | `string[]` | Stacktape resource type identifiers that cannot be deployed |

Use the resource `type` string from your config: `open-search-domain` blocks [OpenSearch domains](/resources/databases/opensearch), `redis` blocks [Redis caches](/resources/databases/redis), and `batch-job` blocks [batch jobs](/resources/compute/batch-job).

**When to set this:**

- **Block expensive managed services:** prevent teams from spinning up OpenSearch or Redis without review.
- **Enforce serverless-only architectures:** block container resource types so teams stick to Lambda functions.
- **Restrict to reviewed services:** block resource types your security or compliance team hasn't approved.

## Resource count limit

`resource-count-limit` caps the number of Stacktape resources in a single stack. The count includes resources Stacktape adds for self-hosted Convex, such as its buckets and container workloads. It excludes generated CloudFormation resources.

| Property | Type | Range | Description |
|---|---|---|---|
| `maxResources` | `number` | `1` to `10000` | Maximum number of Stacktape resources per stack |

**When to set this:** A ceiling of 20 to 30 Stacktape resources keeps stacks modular and limits deploy blast radius. Because one Stacktape resource synthesizes multiple CloudFormation resources, this is an architecture limit, not a CloudFormation quota check.

## Combining guardrails

- **Function memory limit** (`2048 MB`) and **timeout limit** (`60s`) for Lambda and edge functions
- **Container resource limit** (`4` vCPU, `8192 MB`) for Fargate services
- **Resource count limit** (`30`) to keep stacks focused
- **Resource type restriction** blocking unapproved managed services

Pair these with [deployment guardrails](/guardrails/deployment), [security guardrails](/guardrails/security-and-data-protection), and [database guardrails](/guardrails/databases).

## Guardrail violations

The CLI names the guardrail and the resource that exceeded a limit or used a blocked type. For a resource count violation, it reports the stack's count and the limit. Change the config or ask an organization admin to update the guardrail in the Console.

## FAQ

### What's the difference between guardrails and alarms?

Guardrails block bad configurations before deploy. [Alarms](/observability/alarms) monitor running infrastructure and alert you when runtime metrics cross thresholds. For example, a function can pass a `1024 MB` limit at deploy time and still run out of memory at runtime.

### Can I set different resource limits for different stages?

Each resource-limit guardrail can be scoped to **Production stages** only or to **Every stage** in the Console. There is no custom per-stage limit beyond that split. See [guardrails overview](/guardrails/overview#how-guardrails-work) for how Stacktape identifies production stages.

### Will a guardrail block functions that don't set memory or timeout explicitly?

Yes, if the limit is below the default for that type. Regular functions default to `1024 MB` and `20s`. Edge functions default to `128 MB` and `3s`.

### How much does a Lambda function cost per MB of memory?

AWS Lambda bills by request count and duration in GB-seconds, so cost scales linearly with allocated memory and runtime. More memory also gives proportionally more CPU (`1,769 MB` equals 1 full vCPU), which can make CPU-bound functions finish faster. `function-memory-limit` prevents extreme allocations like `10240 MB` from slipping through.

### How does the resource count limit relate to AWS CloudFormation limits?

It counts Stacktape resources, not synthesized CloudFormation resources, so it does not guarantee a template stays under CloudFormation's resource quota. CloudFormation template validation checks AWS limits separately.

### When should I use resource type restriction vs other guardrails?

Use `resource-type-restriction` to ban an entire resource type (such as `web-service` or `open-search-domain`). Use the sizing guardrails when a resource type is allowed but you want to cap its CPU, memory, or timeout.
