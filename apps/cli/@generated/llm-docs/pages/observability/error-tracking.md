# Error tracking

Stacktape error tracking captures and groups runtime errors from your CloudWatch logs without adding an SDK to your code. View and triage issues on the **Error tracking** page of the [Stacktape Console](/stacktape-console/console-overview) or from the [CLI](/cli/errors-list) with `stacktape error list`, `error resolve`, `error ignore`, and `error reopen`.

Configure capture per stack with `deploymentConfig.errorTracking`. Each grouped runtime error is called an issue.

## Migrating to v4

The `issues:*` commands are now `error list`, `error ignore`, `error resolve`, and `error reopen`. The old commands still work so existing scripts and MCP calls keep running. Rename `deploymentConfig.issues` to `deploymentConfig.errorTracking` in YAML and TypeScript configs; the old property name is rejected. Issue IDs and status values stay the same.

## When to use

When you deploy with the Stacktape Console, error tracking is on by default for supported resources. Use it when you want:

- recurring runtime errors grouped with occurrence counts across projects and stages, without scanning raw logs;
- simple issue triage (open, resolve, ignore) in the Console or CLI, with no external service or SDK to set up.

## When NOT to use

Stacktape error tracking reads CloudWatch logs rather than instrumenting your process. If you need breadcrumbs, custom tags, user session tracking, release tracking, or performance profiling, use a dedicated APM tool such as Sentry or Datadog alongside or instead of it.

## Turning error tracking off or limiting stages

With the Console, error tracking is on by default. Without the Console, error tracking defaults to off. Setting `errorTracking.enabled: true` or listing stages for enabled tracking stops the deploy with `CONFIG_NEEDS_CONSOLE`.

The stack's configuration decides. Turn error tracking off for a stack, or limit it to some stages, in `deploymentConfig.errorTracking`; the change takes effect at the stack's next deployment.

```yaml
deploymentConfig:
  errorTracking:
    enabled: true                    # default; false turns error tracking off for this stack
    stages: [production, staging]    # omitted or empty means every stage
```

The Console has one organization-wide switch as well. Click **Settings** on the Error tracking page to open **Error tracking settings**; organization owners and admins can turn error tracking off and on there. While it is off, no error events are recorded for any stack. The same dialog lists the deployed stacks and whether their last successful deployment wired error tracking, so you can see which stacks still run an older CLI.

### What reports errors

Error tracking reads your logs. A resource reports errors when it meets all of these:

- The stack is deployed with the CLI signed in to the [Stacktape Console](/stacktape-console/console-overview).
- **Lambda functions** are packaged with [`js-bundle`](/packaging/function/js-bundle), or with [`buildpack`](/packaging/function/buildpack) and a Python, Go, Java, .NET or Ruby entry file. Rust functions, edge functions and functions packaged as a `custom-artifact` or a container image don't report.
- **Containers** of web, private and worker services and multi-container workloads are packaged with [`js-bundle`](/packaging/containers/js-bundle). Containers built from a `buildpack`, a `dockerfile` or a prebuilt image don't report, and neither do batch jobs.
- Its logging is on: no `logging.disabled: true` and no `logging.logForwarding`.
- Its log group uses the Standard log class. With `logging.logClass: infrequent-access`, AWS does not support the required log subscription filters. Those logs remain available through bounded Logs Insights snapshots in the Console and CLI.

`stacktape deploy` prints whether error tracking is on for the stage and why, for example `Error tracking: on (on by default).` That line covers the stage. Which of its resources report follows from the list above.

## How you get alerted

Errors reach your [alert channels](/observability/alert-channels) through [incidents](/observability/incidents), and only from production stages. Whether a stage counts as production is set by its [stage type](/configuration/stages-and-environments#production-and-non-production-stages).

- A new error opens an incident, or joins an open one, and shows on the Incidents page. An incident that holds only new errors doesn't notify anyone.
- The incident notifies your channels once the error reaches 20 occurrences, or when an error you resolved comes back. An error that joins an incident that already notifies, for example one opened by a firing alarm, notifies at once.
- A muted incident doesn't notify. An incident opened during a deployment notifies only if it outlasts the deployment.
- To receive both opening and escalation notices, select **Incident opened** and **Incident escalated** in the channel's [notification rule](/observability/notifications). New channels include both by default unless you change the selected events.

Errors from non-production stages still appear on the Error tracking page and in `stacktape error list`. [Sent alerts](/observability/alert-history) lists the notifications that incidents send to channels. Individual errors don't get their own rows there.

## What leaves your AWS account

For each detected error, the detector running in your account sends the error message and type, the parsed stack frames, the matching log line, or for a multi-line stack trace the lines around it (4,000 characters at most), the request id and, for a Lambda function, the version its execution environment ran and the time that environment started. It also sends where the error happened (project, stage, region, function name and log group) and how many occurrences the report stands for. Logs themselves stay in your account.

Before sending, known shapes of sensitive text are masked: secrets and tokens (AWS keys, GitHub, Stripe, Slack and Google tokens, JWTs, private key blocks), values under sensitive key names such as `password`, `token` or `authorization`, credentials in URLs, email addresses (the domain stays), IP addresses, card numbers and user home directories in file paths. Masked text reads `[redacted:email]`, `[redacted:secret]` and so on. The Console masks the same shapes again on arrival. Names, street addresses and phone numbers are not detected, because those patterns would also match ids and timestamps in log lines.

During an error storm the detector reports each distinct error once per log batch with its occurrence count, and the Console stores a few occurrence samples per issue per minute. Occurrence counts include every reported occurrence, also those without a stored sample. The detector reports at most 20 distinct errors per log batch and skips log lines older than ten minutes, so a large burst of different errors can be undercounted. Ignored issues stop counting. The Console keeps the newest 100 occurrence samples of each issue.

## Stack traces of bundled JavaScript

A JavaScript or TypeScript function packaged with [`js-bundle`](/packaging/function/js-bundle) runs minified code, so the frames the runtime logs point into the bundle (`/var/task/index.js:1:4821`). Its source maps are not in the deployment package: each deployment stores them in the stack's deployment bucket and tells the Console which maps describe the code each function runs from when.

When an issue is first seen, the Console reads the maps of the code that threw. It picks them by the version the failing execution environment ran, or, for `$LATEST`, by the time the environment started, so an error from an environment started before a later deployment, or from a version an alias still routes traffic to, gets the maps of its own code. It reads them through your connected account's role, limited for that session to the stack's source maps and the function's configuration and tags. The issue's detail page then shows the stack trace in your source files, with the original file, line and function.

The maps contain no source code. The Console stores the mapped file, line, column and function of each frame and keeps nothing else from the maps. Lambda logs in CloudWatch still show the bundled positions. To have Node.js map those as well, set [`keepSourceMapsInPackage`](/packaging/function/js-bundle#source-maps); the Console then shows the frames as Node.js logged them.

Stack traces are mapped for errors from code deployed by the current CLI; errors from earlier deployments show the bundled positions.

## Error types

The detector classifies each error. The Console shows the classification as a plain label on the issue's detail page, while the CLI prints the raw `errorType` value:

| `errorType` | Console label |
|---|---|
| `uncaught` | **Uncaught exception** |
| `caught` | **Logged error** |
| `unhandled_rejection` | **Unhandled promise rejection** |
| `exit_error` | **Process exited** |
| `handler_not_found` | **Handler not found** |
| `panic` | **Panic** |

If an error type is not in this table, the Console also displays the raw `errorType` value. Use the label to recognize similar errors at a glance. The Console supports filtering by status, search text, project, and stage; the CLI [`error list`](/cli/errors-list) command supports filtering by project name, stage, issue status, and result limit.

## Issue statuses

Every issue has one of three statuses. The status filter on the Error tracking page shows the count for each:

| Status | Meaning |
|---|---|
| **Open** | Active error that needs attention |
| **Resolved** | Marked as fixed. If the error happens again, the issue reopens. See [How you get alerted](#how-you-get-alerted) for production notifications. |
| **Ignored** | While the issue is ignored, Stacktape skips new occurrences, and the issue doesn't open or join incidents. Reopen it to count them again. |

The CLI has separate commands for resolving, ignoring, and reopening errors: [`error resolve`](/cli/errors-resolve), [`error ignore`](/cli/errors-ignore), and [`error reopen`](/cli/errors-reopen).

## Viewing issues in the Console

Open **Observability → Error tracking** in the Console sidebar. The status filter at the top shows counts for Open, Resolved, Ignored, and All issues.


> Screenshot: Stacktape Console Error tracking page showing the status filter with Open, Resolved, Ignored and All counts, search, project and stage filters, and a table of open runtime errors with columns for error, events and last seen Caption: The TypeError in the issue list


### Issue table

Below the filters, a table lists issues with these columns:

| Column | Shows |
|---|---|
| **Error** | The error message, with the project, stage, function name and, when known, the code location below it |
| **Events** | How many times the error has occurred and when it started, for example "214 since 24m ago" |
| **Last seen** | Time of the most recent occurrence |
| **Status** | Open, Resolved or Ignored. Shown when the status filter is not Open. |

Clicking a row navigates to the selected issue. If your role can manage errors, the menu at the end of a row resolves, ignores or reopens the issue.

### Filtering

Four filters combine to narrow the list:

- **Status:** Open (default), Resolved, Ignored, or All.
- **Search:** substring match against error messages.
- **Project:** limit to one project.
- **Stage:** limit to one stage (includes stages from your projects plus stages seen in existing issues).

Rows default to sorting by **Last seen** descending and fill the window height. Changing any filter resets to the first page. If a link narrowed the results to a resource or time range, click **Clear scope** to remove those restrictions.

### Issue page

The issue's page shows:

- the issue's status, for example **Still happening** or **Came back**, and a link to its open incident, if it has one;
- the error message and stack trace, in your source files for [bundled JavaScript](#stack-traces-of-bundled-javascript) when the maps match;
- the failing request's CloudWatch logs. If the Console can't find or read them, for example because they expired or the log line has no request id, it shows the log line saved with the error;
- the function that reported the error, the deploy that was live when it first appeared and the latest deploy since then;
- links to the resource's failed traces and metrics around the error, and to other open errors on the same stage.


> Screenshot: Stacktape Console issue page for a TypeError: it is still happening and part of an open incident, with the stack trace in source files, the log lines of the failing request, and the function and deployments in an About this error panel Caption: The same TypeError with its stack trace and request logs


## Managing issues from the CLI

The error commands require a Stacktape [API key](/stacktape-console/api-keys) or sign-in (`stacktape login`) because error tracking runs in the Console. Pass `--agent` for raw JSON output in scripts or coding agents.

### Listing issues

[`stacktape error list`](/cli/errors-list) prints a table with ID, status, error message, error type, function name, project, stage, occurrence count, and last seen. The default limit is 25.

```bash
stacktape error list
```

Filter by project, stage, or status:

```bash
stacktape error list --project my-api --stage production --status OPEN
```

Set a custom limit:

```bash
stacktape error list --limit 50
```

In agent mode (`--agent`), the command prints the raw `listIssues` response as JSON.

### Changing issue status

Update an issue's status with [`stacktape error resolve`](/cli/errors-resolve), [`stacktape error ignore`](/cli/errors-ignore), or [`stacktape error reopen`](/cli/errors-reopen), passing the ID from `stacktape error list`:

```bash
stacktape error resolve <issue-id>
```

## Error tracking vs logs vs alarms

| | Error tracking | [Logs](/observability/logs) | [Alarms](/observability/alarms) |
|---|---|---|---|
| **Purpose** | Group and triage runtime errors | Inspect raw output from functions and containers | Alert on CloudWatch metric thresholds |
| **Grouping** | Fingerprinted issues with counts | Individual log lines | One alarm per threshold rule |
| **Action model** | Resolve, ignore, or reopen | Search and filter via [`stacktape logs`](/cli/logs) | Notify configured targets and, with Console history enabled, open or join incidents |
| **Best for** | Catching recurring bugs and regressions | Debugging a specific request | Catching broad degradation (error rate, CPU, latency) |

## Limitations

- **No in-process SDK:** errors that are silently caught without logging or producing output are not captured.
- **Log pattern matching:** diagnostic log lines that look like error messages can be recorded as issues. Ignore false positives to stop counting them.

## FAQ

### How do I turn error tracking off for a stack?

Set `deploymentConfig.errorTracking.enabled: false` in your config and deploy. To limit capture to specific stages, list them in `deploymentConfig.errorTracking.stages`. Organization owners and admins can also toggle error tracking for every stack at once under **Settings** on the Error tracking page.

### Why aren't my issues showing up?

Log subscriptions are added during deployment, so a stack reports only after deploying with Stacktape v4 while signed in to the Console. Check whether the resource [can report errors](#what-reports-errors); `stacktape deploy` prints whether error tracking is on for the stage and why. Open **Settings** on the Error tracking page to see whether each deployed stack wired error tracking and whether the organization-wide switch is on.

### Does issue monitoring add cost?

The detector runs as a Lambda function in your account when CloudWatch logs match its filter. [AWS charges](/managing-costs/overview) depend on how often it runs and how long it takes. Stacktape doesn't charge per error.

### How is Stacktape error tracking different from Sentry or Datadog?

Stacktape error tracking needs no SDK, but because it reads CloudWatch logs rather than running in-process, it does not capture breadcrumbs, custom tags, user sessions, performance traces, or unlogged caught errors. Use it for built-in error triage, and add an APM tool if you need deep in-process context.

### What happens to existing issues when I disable monitoring?

Existing issues stay visible and searchable in the Console; only new error capture stops.

### When should I use issues vs alarms for error monitoring?

[Alarms](/observability/alarms) tell you when an aggregate metric crosses a threshold, such as a function's error rate exceeding 5%. Check error tracking for exceptions from that function around the same time.
