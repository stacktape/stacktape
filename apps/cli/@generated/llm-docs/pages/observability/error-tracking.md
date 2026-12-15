# Error tracking

Stacktape error tracking automatically captures and groups runtime errors from your CloudWatch logs with no SDK to install. It is on by default for supported resources. View and triage grouped errors (called **issues**) under **Observability → Error tracking** in the Console, or with `stacktape error list`, `resolve`, `ignore`, and `reopen` in the CLI.

Because it reads CloudWatch logs instead of instrumenting your process, use a dedicated APM like Sentry or Datadog alongside or instead of it if you need breadcrumbs, user sessions, custom tags, or performance profiling. (For account-free CLI behavior, see [Without a Stacktape account](/without-an-account/overview).)


## Viewing and triaging issues in the Console

Open **Observability → Error tracking** in the Console sidebar.


> Screenshot: Stacktape Console Error tracking page showing the status filter with Open, Resolved, Ignored and All counts, search, project and stage filters, and a table of open runtime errors with columns for error, events and last seen Caption: The TypeError in the issue list


### Filtering and statuses

Combine the status tabs (**Open**, **Resolved**, **Ignored**, **All**, each with counts), **Search** (substring match on error message), **Project**, and **Stage**. Rows sort by **Last seen** descending by default. If a link scoped the list to a resource or time window, click **Clear scope** to widen it.

| Status | Behavior |
|---|---|
| **Open** | Active error needing attention (amber dot marks errors seen in the last hour). |
| **Resolved** | Marked fixed. Reopens automatically if the error returns (and alerts immediately on production). |
| **Ignored** | Skips new occurrences and doesn't open or join incidents until reopened. |

| Column | Shows |
|---|---|
| **Error** | Error message, plus project, stage, function name, and code location underneath. |
| **Events** | Occurrence count and first-seen time (for example, `214 since 24m ago`). |
| **Last seen** | Most recent occurrence time. |
| **Status** | Shown when viewing Resolved, Ignored, or All. |

Use the row menu at the right edge to **Resolve**, **Ignore…**, or **Reopen** without opening the detail view.

### Issue detail page

Click any row to inspect:

- Current state (**Still happening**, **Came back**) and a link to its open [incident](/observability/incidents).
- The full error message, classification label, and stack trace (mapped to your source files for [bundled JavaScript](#stack-traces-of-bundled-javascript)).
- The failing request's CloudWatch logs (or the saved log line if CloudWatch logs expired or lacked a request ID).
- The reporting function, the deploy live when it first appeared, the latest deploy since then, and links to related traces, metrics, and sibling errors on the stage.


> Screenshot: Stacktape Console issue page for a TypeError: it is still happening and part of an open incident, with the stack trace in source files, the log lines of the failing request, and the function and deployments in an About this error panel Caption: The same TypeError with its stack trace and request logs


## Managing issues from the CLI

Use [`stacktape error list`](/cli/errors-list) (default limit `25`), [`error resolve`](/cli/errors-resolve), [`error ignore`](/cli/errors-ignore), and [`error reopen`](/cli/errors-reopen). Pass `--agent` for JSON output.

```bash
stacktape error list
```

```bash
stacktape error list --project my-api --stage production --status OPEN
```

```bash
stacktape error list --limit 50
```

```bash
stacktape error resolve <issue-id>
```

## Turning error tracking off or limiting stages

Error tracking is on by default for every stage. Override it per stack in `deploymentConfig.errorTracking` (takes effect on the next deploy):


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' })
  });

  return {
    deploymentConfig: {
      errorTracking: {
        enabled: true, // Set to false to turn off error tracking for this stack.
        stages: ['production', 'staging'] // Omit or leave empty for every stage.
      }
    },
    resources: {
      api
    }
  };
});
```


For an organization-wide toggle, click **Settings** on **Observability → Error tracking** (owners and admins). While off, no stack records new errors. **Error tracking settings** also shows each deployed stack's coverage (**Reporting**, **Needs a deploy** for pre-v4 stacks, or **Off in config**).

### What reports errors

A resource reports errors when all of the following hold:

- **Lambda functions:** packaged with [`js-bundle`](/packaging/function/js-bundle), or [`buildpack`](/packaging/function/buildpack) with Python, Go, Java, .NET, or Ruby (Rust, edge functions, `custom-artifact`, and container-image Lambdas don't report).
- **Containers:** web, private, worker, and multi-container workloads packaged with [`js-bundle`](/packaging/containers/js-bundle) (buildpack, Dockerfile, prebuilt images, and batch jobs don't report).
- **Logging:** enabled (`logging.disabled` not `true`), no `logging.logForwarding`, and Standard log class (`logging.logClass: infrequent-access` doesn't support AWS log subscription filters).

`stacktape deploy` prints whether error tracking is on for the stage and why (for example, `Error tracking: on (on by default).`).

## How you get alerted

Errors alert your [alert channels](/observability/alert-channels) through [incidents](/observability/incidents) on **production** stages only (determined by [stage type](/configuration/stages-and-environments#production-and-non-production-stages)); non-production errors still show on **Error tracking** and in `stacktape error list`.

- A new error opens or joins an incident silently (no notification yet).
- The incident notifies your channels when the error reaches **20 occurrences**, when a **resolved** error comes back, or when it joins an already-notifying incident (such as a firing alarm).
- Muted incidents don't notify, and incidents opened during a deploy notify only if they outlast it.
- Keep **Incident opened** and **Incident escalated** selected in your channel's [notification rule](/observability/notifications) (on by default).

## What leaves your AWS account

Raw CloudWatch logs stay in your AWS account. For each detected error, the in-account detector Lambda sends only: error message and type, parsed stack frames, the matching log line (or surrounding stack trace lines, max 4,000 characters), request ID, Lambda version and environment start time, location metadata (project, stage, region, function name, log group), and batch occurrence count.

Before anything leaves your account (and again on arrival in the Console), Stacktape masks known sensitive shapes as `[redacted:secret]`, `[redacted:email]`, and similar: AWS/GitHub/Stripe/Slack/Google tokens, JWTs, private key blocks, values under sensitive keys (`password`, `token`, `authorization`), URL credentials, email local parts (domain kept), IP addresses, card numbers, and user home directories. Names, street addresses, and phone numbers aren't masked because those patterns collide with log IDs and timestamps.

During error storms, the detector deduplicates per log batch (at most 20 distinct errors per batch, skipping lines older than 10 minutes), counts every reported occurrence, and stores a few samples per issue per minute (keeping the newest 100 samples per issue). Ignored issues stop counting.

## Stack traces of bundled JavaScript

For JavaScript/TypeScript functions packaged with [`js-bundle`](/packaging/function/js-bundle), deployments upload source maps to the stack's deployment bucket instead of the function zip. When an issue first appears, the Console reads the matching version's maps via a tightly scoped session on your connected account role, stores only mapped file/line/column/function names (never source code), and shows your original source locations on the issue page.

CloudWatch logs still show bundled positions unless you set [`keepSourceMapsInPackage`](/packaging/function/js-bundle#source-maps). Source-map resolution applies to deployments made with the current CLI.

## Error types and comparison

| `errorType` (CLI) | Console label |
|---|---|
| `uncaught` | **Uncaught exception** |
| `caught` | **Logged error** |
| `unhandled_rejection` | **Unhandled promise rejection** |
| `exit_error` | **Process exited** |
| `handler_not_found` | **Handler not found** |
| `panic` | **Panic** |

| | Error tracking | [Logs](/observability/logs) | [Alarms](/observability/alarms) |
|---|---|---|---|
| **Purpose** | Group and triage runtime errors | Inspect raw output | Alert on CloudWatch metric thresholds |
| **Grouping** | Fingerprinted issues with counts | Individual log lines | One alarm per threshold rule |
| **Action** | Resolve, ignore, reopen | Search/filter in Console or [`stacktape logs`](/cli/logs) | Open/join incidents and notify targets |

**Limitations:** silently caught errors that log nothing aren't captured, and noisy diagnostic log lines matching error patterns can create false positives (ignore them to stop counting).

## Migrating from v3

In v4, `issues:*` commands were renamed to `error list`, `error resolve`, `error ignore`, and `error reopen` (old aliases still work). Rename `deploymentConfig.issues` to `deploymentConfig.errorTracking` in your config; the old key is rejected.

## FAQ

### Why aren't my issues showing up?

Log subscriptions are wired on deploy, so stacks must be deployed with Stacktape v4. Verify the resource [can report errors](#what-reports-errors), check the `Error tracking:` line from `stacktape deploy`, and open **Settings** on **Observability → Error tracking** to confirm the org toggle is on and the stack shows **Reporting**.

### Does error tracking add cost?

Stacktape doesn't charge per error. You pay only standard AWS Lambda charges when CloudWatch log matches invoke the in-account detector function.

### How is Stacktape error tracking different from Sentry or Datadog?

Stacktape needs no SDK and works out of the box from CloudWatch logs, but doesn't capture breadcrumbs, custom tags, user sessions, performance traces, or unlogged caught errors. Add an APM tool if you need deep in-process instrumentation.

### What happens to existing issues when I disable error tracking?

Existing issues stay visible and searchable in the Console; only new error capture stops.
