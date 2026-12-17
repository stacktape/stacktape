# Observability Overview

The CLI reads CloudWatch logs, metrics, and alarm states directly from your AWS account. You don't need a Stacktape account for those commands. The Stacktape Console also shows X-Ray traces and synthetic test results, groups related problems into incidents, and routes alerts to your team. Deploying with a Console connection enables error tracking by default.

## Which one do I need?

Four of these tell you that something broke. Error tracking is on by default when you deploy with the Console; you add the others where they pay off:


> Picture: Which monitor to add. If a whole flow such as sign-in or checkout has to work, add a synthetic test. If one public address has to answer, add an uptime check. If a number has to stay under a limit, such as the error rate or the database's CPU, add an alarm. Otherwise error tracking, which is on by default, reports what your code throws.


## Observability surfaces

| Surface | CLI | Console | Config |
|---------|-----|---------|--------|
| [Logs](/observability/logs) | [`stacktape logs`](/cli/logs) | Paginated log viewer with filter patterns | `logging` (`retentionDays`, `logClass`, `disabled`) |
| [Metrics](/observability/metrics) | [`stacktape metrics`](/cli/metrics) | Charts for 9 metric categories | — |
| [Tracing](/observability/tracing) | — | Trace search and waterfall views | `stackConfig.tracing` and per-resource `tracing` |
| [Uptime checks](/observability/uptime-checks) | — | Live status, availability history, incidents | `uptime-check` resource (requires Console) |
| [Synthetic tests](/observability/synthetic-tests) | — | Run history with screenshots and step timing | `synthetic-test` resource |
| [Alarms](/observability/alarms) | [`stacktape alarm list`](/cli/alarms), `stacktape alarm export` | Alarm state and CloudWatch history | `alarms` on supported resources |
| [Incidents](/observability/incidents) | [`stacktape incident list`](/cli/incidents), `show`, `ack`, `resolve`, `watch` | Correlated incident queue, evidence, and [AI assessment](/observability/incident-ai) | — |
| [Error tracking](/observability/error-tracking) | [`stacktape error list`](/cli/errors-list), [`resolve`](/cli/errors-resolve), [`ignore`](/cli/errors-ignore), [`reopen`](/cli/errors-reopen) | Error inbox with grouping and occurrence counts | On by default with Console; `deploymentConfig.errorTracking` |
| [Alert channels](/observability/alert-channels) | — | Create and manage Slack, Teams, Discord, Email, and Webhook channels | `console-channel` or `slack-app` in `notificationChannels` |
| [Notification rules](/observability/notifications) | — | Which Stacktape events each channel receives | — |
| [Sent alerts](/observability/alert-history) | — | Delivery status for alerts sent by the Console | — |
| [Log forwarding](/observability/log-forwarding) | — | — | `logging.logForwarding` (`datadog`, `highlight`, `http-endpoint`) |

## Logs

Lambda functions, container workloads, and batch jobs stream `stdout` and `stderr` to CloudWatch Logs by default. Use [`stacktape logs`](/cli/logs) to filter by resource, time range, or keyword and follow new log lines in your terminal, or open the Console log viewer to browse logs across resources and stages with filter patterns and preset or custom time windows.

For rarely inspected logs on a new resource or stage, set `logging.logClass: 'infrequent-access'` to lower CloudWatch ingestion cost. Infrequent Access log groups do not support live tail, error tracking, or log forwarding; Stacktape reads them through bounded Logs Insights snapshots. See [Logs](/observability/logs).

## Metrics

AWS emits infrastructure metrics (invocations, errors, duration, CPU, memory, latency, connections) with no instrumentation. The Console can chart nine categories of metrics: Lambda, ECS, RDS, API Gateway, DynamoDB, S3, CloudFront, Cognito, and Redis. [`stacktape metrics`](/cli/metrics) prints terminal sparklines for Lambda functions, ECS services (web, private, worker, and multi-container workloads), relational databases, and HTTP API Gateways. See [Metrics](/observability/metrics).

## Tracing

Enable OpenTelemetry distributed tracing stack-wide with `stackConfig.tracing: { enabled: true }` (and override or opt out per resource with `tracing`). Stacktape automatically instruments supported Node.js, Python, Java, and .NET Lambda runtimes. For containers, Stacktape adds a collector sidecar. Your app needs an OpenTelemetry SDK to send traces to it. Traces stay in your AWS account via AWS X-Ray Transaction Search and can be inspected as waterfalls on the Console's **Traces** page. See [Tracing](/observability/tracing).

## Uptime checks and synthetic tests

- **[Uptime checks](/observability/uptime-checks)** deploy small prober Lambdas in your own AWS account (three regions by default) to check a public HTTP endpoint. By default, 2xx and 3xx responses pass. You can also check the response body. Uptime checks require the Console.
- **[Synthetic tests](/observability/synthetic-tests)** run scheduled Playwright browser scripts or multi-step API scripts on AWS CloudWatch Synthetics to test flows such as sign-in or checkout, with run artifacts stored in your deployment bucket. Browser tests can include screenshots.

## Alarms

Alarms watch CloudWatch metrics and fire when a threshold is breached. Define them directly in stack config under `alarms` on supported resources (Lambda functions, web services, relational databases, HTTP API Gateways, Application Load Balancers, SQS queues, durable workflows, and Convex) so thresholds live in version control and deploy with your code. A firing alarm can notify its configured `notificationChannels`. If the stack reports the alarm to the Console, it can also open or join an [incident](/observability/incidents).

- **Inspect from the CLI:** run [`stacktape alarm list`](/cli/alarms) to check current alarm states in a stack.
- **Legacy Console rules:** existing rules remain visible under **Legacy alarm rules** in the Console, which no longer creates or edits rules. Run `stacktape alarm export` to print the rules as config entries. When you add one to a resource, include the old rule's name in `disabledGlobalAlarms` to avoid duplicate alarms.

See [Alarms](/observability/alarms) for supported triggers, defaults, and evaluation windows.

## Incidents

Stacktape correlates firing alarms, failing uptime checks and synthetic tests, production runtime error groups, unhealthy CloudFormation stacks, and expiring certificates into [incidents](/observability/incidents) using project, stage, region, resource, release, and time. Triage incidents from the Console or the CLI (`incident list`, `ack`, `show`, `resolve`, `watch`). `stacktape incident show` prints a read-only handoff bundle for coding agents.

Connect an Anthropic, OpenAI, or xAI API key in the Console for automatic incident briefings. You can also start **Investigate with AI** or **Fix with AI** on your project's runner using an organization key or your own subscription. A fix needs a GitHub repository connected through the Stacktape GitHub App and a recorded release commit. See [AI assessment, investigation and fixes](/observability/incident-ai) for permissions and setup.

From the first error to the fix, one incident collects everything:


> Picture: One incident from the first error to the fix. 1: production throws a TypeError, and Stacktape opens an incident without an alert. 2: the alarm api-5xx fires and joins the same incident. 3: your team gets one alert in Slack. 4: someone acknowledges it. 5: they click Fix with AI. 6: Stacktape opens a draft pull request. 7: they merge it, which deploys production. 8: the alarm recovers. 9: they resolve the error, and the incident closes.


## Error tracking

Error tracking is a built-in error inbox on the Console's **Error tracking** page and in the CLI ([`error list`](/cli/errors-list), [`error resolve`](/cli/errors-resolve), [`error ignore`](/cli/errors-ignore), [`error reopen`](/cli/errors-reopen)). When you deploy with the Console, it is on by default for every stage. Without the Console, it defaults to off; enabling `deploymentConfig.errorTracking` without a Console connection stops the deploy with `CONFIG_NEEDS_CONSOLE`.

**How detection works:** During deployment, Stacktape attaches CloudWatch Logs subscription filters to supported Lambda functions (`js-bundle`, or `buildpack` for Python, Go, Java, .NET, and Ruby) and `js-bundle` containers. The stack's service Lambda masks known sensitive patterns before sending the error message, stack frames, and up to 4,000 characters of matching log context to the Console. See [what leaves your AWS account](/observability/error-tracking#what-leaves-your-aws-account) for the full list of fields. The Console groups errors with the same fingerprint in each project and stage. Each group shows the affected resource and occurrence count.

A new production error opens or joins an incident. An incident with only new errors normally starts notifying channels when an error reaches 20 occurrences or a resolved error recurs. See [how you get alerted](/observability/error-tracking#how-you-get-alerted) for channel rules and exceptions.

**Turning it off or limiting stages:** Configure `deploymentConfig.errorTracking` (`enabled: false` or a `stages` list) and redeploy. Organization owners and admins can also disable recording across all stacks in **Error tracking settings** (**Settings** on the Error tracking page).

The detector skips log lines older than 10 minutes. Per invocation, it reports up to 20 distinct errors and looks up context up to 5 times. The Console keeps the newest 100 occurrence samples per issue. Counts include reported occurrences without a stored sample, but a burst of distinct errors can be undercounted.

**Limitations:** Because detection matches log patterns, it can miss custom error formats or pick up logs that only resemble errors. Stacktape skips error tracking on workloads with `logging.disabled: true`, `logging.logForwarding`, `logging.logClass: 'infrequent-access'`, `buildpack` containers, user-managed packaging (`dockerfile`, `prebuilt-image`, `custom-artifact`), edge functions, batch jobs, unsupported languages, or stages excluded by `deploymentConfig.errorTracking`. See [Error tracking](/observability/error-tracking).

## Alert channels

Alert channels are reusable Console destinations for incidents, notification rules, budget alerts, and config alarms. Stacktape supports six channel types: **Slack (Stacktape app)**, **Slack** (your own bot token), **Microsoft Teams**, **Discord**, **Email**, and **Webhook**.

Config alarms can reference Console channels via `console-channel` or `slack-app`, or define inline channels (`slack`, `ms-teams`, `discord`, `email`, `webhook`) directly in the stack config so they deliver without the Console. See [Alert channels](/observability/alert-channels).

## Notification rules

Notification rules control which Stacktape events each alert channel receives: deployments (started, succeeded, failed, rolled back), deletions, rollbacks, Git push and preview deployments, script runs, secret and SSM parameter changes, incidents (opened, escalated, resolved), and new critical or high security findings.

Manage rules on each channel's page in the Console. You can limit rules to specific projects and stages. Secret and SSM parameter changes apply to the whole organization. See [Notification rules](/observability/notifications).

## Sent alerts

**Sent alerts** shows which alerts the Console sent and whether each provider accepted them. It includes incidents, deploy and change notifications, alarms sent to Console channels, and budget alerts.

- **Alarm history:** CloudWatch state changes (when an alarm fired and recovered), opened from an alarm on the Alarms page.
- **Budget history:** budget threshold alerts under **Budgets → History**.

Notification rule deliveries appear in [Sent alerts](/observability/alert-history); the old `/notifications/history` URL opens it filtered to deploys and changes.

## Log forwarding

Log forwarding streams workload logs to an external platform through AWS Kinesis Data Firehose, with failed deliveries backed up to S3. Use `datadog` or `highlight` for those integrations. For a custom HTTPS endpoint that accepts Firehose deliveries, use `http-endpoint`.

Because AWS limits each CloudWatch log group to two subscription filters, Stacktape skips error tracking on any workload with `logForwarding` configured. AWS also does not support subscription filters on Infrequent Access log groups, so Stacktape rejects combining `logging.logClass: 'infrequent-access'` with `logForwarding`. See [Log forwarding](/observability/log-forwarding) for setup and [Firehose costs](/observability/log-forwarding#how-much-does-kinesis-data-firehose-cost) for pricing.

## CLI vs Console

`stacktape logs`, `stacktape metrics`, and `stacktape alarm list` query AWS directly and work with or without a Stacktape account. Incidents, error tracking, uptime checks, managed alert channels, notification rules, and Sent alerts require the Console.

**Use the CLI when:**
- You are debugging a failing deployment or runtime error from your terminal.
- You want a quick metric check or live log tail without opening a browser.
- You are scripting checks in CI/CD or handing an incident bundle (`stacktape incident show`) to a coding agent.

**Use the Console when:**
- You need metric dashboards, trace waterfalls, or uptime status across projects and stages.
- Your team triages incidents and runtime errors together.
- You want alert channels, notification rules, and a delivery log under **Sent alerts**.

## FAQ

### Can I use Datadog or another external platform instead of CloudWatch?

You can use Datadog, Highlight.io, or a custom HTTPS endpoint to search and analyze logs. [Log forwarding](/observability/log-forwarding) still reads from CloudWatch Logs and sends a copy through Kinesis Data Firehose. Metrics and alarms stay in CloudWatch.

### Do I need to instrument my code to get logs and metrics?

No. Lambda functions and container workloads send `stdout` and `stderr` to CloudWatch Logs automatically, and AWS emits infrastructure metrics (invocations, errors, CPU, memory, latency) without code changes. For application-specific metrics, publish custom metrics directly using the [AWS CloudWatch custom metrics documentation](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/publishingMetrics.html).

### Where do I configure alarms?

Define `alarms` on each resource in your stack configuration and deploy. The Console displays deployed alarm state and history. Export legacy Console rules with `stacktape alarm export` before moving them into config. See [Alarms](/observability/alarms#migrating-legacy-console-alarm-rules).

### How does issue detection differ from log monitoring?

[Error tracking](/observability/error-tracking) is an error inbox that detects, groups, and counts recurring runtime errors automatically (on by default when deploying with the Console). Log monitoring via [`stacktape logs`](/cli/logs) or the Console gives you raw log lines. Error tracking answers what is broken across your stack; logs answer what happened during a specific request.

### Why isn't issue detection picking up my errors?

Detection matches common runtime error patterns (unhandled exceptions, tracebacks, panics, fatal errors) for TypeScript/JavaScript, Python, Go, Java, .NET, and Ruby, so custom error formats can be missed. Check the [packaging and logging requirements](#error-tracking). Stacktape adds subscriptions when you deploy with a Console connection, so deploy the stack with v4 after changing these settings. **Error tracking settings** lists which deployed stacks have subscriptions.

### Why does enabling log forwarding disable issue detection on a workload?

Both features attach a CloudWatch Logs subscription filter, and AWS allows at most two subscription filters per log group. When [log forwarding](/observability/log-forwarding) is enabled on a workload, Stacktape skips error tracking there to avoid hitting that limit. Leave log forwarding off on a workload if you want Stacktape error tracking for it.

### How much does observability cost on AWS?

AWS charges depend on how much you log, which alarms you create, and how much data you forward. See [Firehose costs](/observability/log-forwarding#how-much-does-kinesis-data-firehose-cost) for forwarding charges and [Managing costs](/managing-costs/overview) for tracking and limiting spend.
