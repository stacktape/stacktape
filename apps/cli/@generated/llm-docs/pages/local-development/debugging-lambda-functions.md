# Debugging Lambda Functions

Stacktape [dev mode](/local-development/dev-mode-overview) runs your Lambda functions on real AWS Lambda while you edit code locally. It deploys a minimal dev stack, streams function logs to the dev TUI, and lets you rebuild individual functions on demand (or on save with `--watch`) without a full CloudFormation deploy.

## How it works

[Container workloads](/local-development/debugging-containers) run locally in Docker. Selected functions run in AWS with the dev stack's IAM roles and event sources.

The first start creates a dev stack for the stage. Later starts reuse it unless the cloud configuration or images change, or required outputs are missing.

1. **Load config:** Stacktape reads your config and finds dev-compatible resources (functions, containers, frontends, databases).
2. **Select resources:** pick resources interactively, or pass `--resources` / `--skip-resources`.
3. **Deploy dev stack:** creates or updates the dev stack when needed.
4. **Start local databases:** starts selected databases as Docker containers on your machine.
5. **Connect the dev box:** when deployed functions use local databases, dev mode starts the [dev box](#connecting-to-local-databases) if stopped and opens one tunnel per database.
6. **Run workloads and stream logs:** deploys selected functions, streams logs in the dev TUI, and accepts rebuild commands.

## Starting dev mode

Run [`stacktape dev`](/cli/dev) to launch the interactive picker, or select resources directly with flags.

Run all dev-compatible resources in your config:

```bash
stacktape dev --stage local --region eu-west-1 --resources all
```

Run only specific Lambda functions by name (comma-separated):

```bash
stacktape dev --stage local --region eu-west-1 --resources myApi,myWorker
```

Run everything except specific resources:

```bash
stacktape dev --stage local --region eu-west-1 --skip-resources myWorker
```

In a terminal, omitting both `--resources` and `--skip-resources` opens a picker with every dev-compatible resource pre-selected. Both flags accept comma-separated names. If a name doesn't match, Stacktape lists available resources and suggests close matches when it finds them.

This [Lambda function](/resources/compute/lambda-function) appears in the dev picker.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    memory: 512,
    timeout: 30
  });

  return {
    resources: { api }
  };
});
```


`memory` sets the allocation in MB (CPU scales proportionally; default `1024 MB`), and `timeout` sets the maximum runtime in seconds (default `20s`). See [Lambda functions](/resources/compute/lambda-function) for full ranges and options.

### First-time setup

The first run deploys a dev stack. Dev mode never updates or deletes a stack it did not create, regardless of its name or status. Choose another stage, or explicitly delete an unwanted stack. A dev stack in `ROLLBACK_COMPLETE` cannot be updated: delete it explicitly before starting again. A dev stack in `UPDATE_ROLLBACK_COMPLETE` can restart normally. A stack still rolling back or in `UPDATE_ROLLBACK_FAILED` must finish or recover before an update can proceed.

Use a dedicated stage name for dev mode, such as `dev`, `dev-local`, or a personal stage like `dev-jane`.


> **Warning:** Dev mode and full deployments share the same stage namespace. Running `stacktape dev --stage production` against an existing `production` deployment will be rejected. Always use a separate stage name for dev mode.


If your config includes `beforeDev` [hooks](/configuration/hooks-and-scripts) with a `scriptName`, dev mode registers those hook names in the dev TUI during startup.

## Rebuilds

After changing your function code, rebuild it from the dev TUI without leaving the session, or start dev mode with `--watch` to rebuild on save.

The dev TUI supports these keys:

| Key | Action |
|---------|--------|
| Ctrl+R | From Overview, rebuild a workload. If there are several, pick one by number. |
| Ctrl+A | From Overview, rebuild all workloads |
| Tab | Switch between the dashboard and logs |
| Ctrl+C | Stop dev mode and exit |

Press `Ctrl+R` and pick the single function you're editing instead of rebuilding every workload.

## Viewing logs

During an active dev session, read logs live in the dev TUI. For deployed stages outside dev mode, use [`stacktape logs`](/cli/logs).

### Dev TUI log streaming

The dev TUI streams function output, errors, and stack traces alongside status for every running workload and local database. Formatting logs as JSON makes them easier to filter later with [`stacktape logs`](/cli/logs) and CloudWatch Logs Insights.

### Historical logs with logs

Use [`stacktape logs`](/cli/logs) to inspect CloudWatch logs for any deployed function. Pass the function's resource name positionally (or with `--resource-name`):

```bash
stacktape logs myApi --stage production --region eu-west-1
```

For Standard log groups, `stacktape logs` in a terminal shows up to 100 events from the last hour and follows new lines (`--follow=false` takes a one-shot snapshot).

View the last 30 minutes of logs:

```bash
stacktape logs myApi --stage production --region eu-west-1 --since 30m
```

Filter logs containing a specific pattern:

```bash
stacktape logs myApi --stage production --region eu-west-1 --filter "ERROR"
```

Run a CloudWatch Logs Insights query for structured searching:

```bash
stacktape logs myApi --stage production --region eu-west-1 --query "fields @timestamp, @message | filter @message like /error/ | sort @timestamp desc | limit 20"
```

`--since` accepts relative values (`1h`, `30m`, `1d`, `5s`) or ISO timestamps, and `--until` sets the upper time bound for both one-shot reads and `--query` Logs Insights queries. `--limit` controls the snapshot or initial batch size (default `100`). `--raw` prints one JSON object for standard reads (cannot be combined with `--follow`). `--query` prints formatted rows unless agent mode is active. Infrequent Access log groups only support snapshots through Logs Insights. Use `--query` to filter them.


> **Warning:** CloudWatch Logs Insights queries (via `--query`) are billed by AWS based on the amount of data scanned. Use narrow time ranges and specific filters on high-volume functions.


## Connecting to local databases

Deployed dev functions reach the [local databases](/local-development/local-databases) on your machine through the **dev box**. A function that uses a local database, through `connectTo` or `$ResourceParam`, gets the database's usual `STP_*` variables pointing at the box, and the box forwards each connection to your machine.

```
dev function (dev network, private subnet) ──► dev box ──► Systems Manager session ──► your machine ──► local database
```

Nothing is published on the internet. Your machine opens the connection to the box, through an AWS Systems Manager session authenticated by your AWS credentials and encrypted. On the box, the relay port of each database admits only dev functions.

The AWS account is the trust boundary. Every dev function in the account's dev network can reach every developer's relay ports, not only the functions of that developer's stage. Local DynamoDB and OpenSearch have no password, and local Redis has one only when its `defaultUserPassword` is set; Postgres and MySQL always have one. The passwords of local databases, including the ones Stacktape generates, are written into the dev functions' environment variables, so they appear in the dev stack's Lambda configuration and CloudFormation template. They are valid only for the databases on your machine. Use a separate AWS account for people who must not reach each other's local databases.

A database's relay port stays open for 2 minutes after its session ends, so a session that restarts finds it open. A function that connects while no session holds the port, for example a schedule that fires during a restart, waits up to 30 seconds for the next session of the stage and then reaches its database. When no session comes back in time, the box closes the connection, and the database client reports a closed connection. A connection is refused when no session has opened the port since the box started, or when the last session ended more than 2 minutes before.

A query takes your machine's round trip to the region plus a few milliseconds; about 45 ms from Central Europe to `eu-west-1`. Bulk transfers are limited to about 0.7 MB/s per developer by Systems Manager, so a query that returns 5 MB takes about 7 s. Seeding or exporting large amounts of data is faster from your machine directly.

### The dev network

The first `stacktape dev` that needs it creates the **dev network** of the AWS account and region, once; every later session and stage reuses it. Creating it takes about 4 minutes, most of it Lambda creating the network interfaces of dev functions. The dev stack deploys meanwhile, so a first start that creates both takes about 5 minutes. The network has:

- a VPC with private subnets, where dev functions that use a local database run, and every dev function with `joinDefaultVpc: true`. All of them share one security group, so new dev stages create their functions in seconds;
- the dev box, a `t4g.nano` EC2 instance. It runs the relay for local databases and gives VPC functions internet access (it is their NAT).

A dev stage no longer creates a VPC or NAT of its own. VPC functions work in dev mode and reach the internet through the box. The exception is a dev stage that still deploys VPC resources itself, such as a database marked `dev.remote`: its VPC functions stay in that stage's VPC and cannot reach local databases.

The dev box costs about $0.01 per hour while a dev session runs. It stops itself 30 minutes after the last session ends, and the next `stacktape dev` starts it again (the TUI shows "Starting the dev box…", which takes about 30 seconds and overlaps the rest of startup). A stopped box costs about $0.75 per month for its disk and the SSM parameter that holds its relay. While it is stopped, dev functions in the network have no internet access: schedules and queue consumers of a dev stage that fire while nobody develops fail until the next session.

See the network with [`stacktape dev network`](/cli/dev-network) and delete it with `stacktape dev network delete`.

### Several developers

Each developer runs dev mode against their own stage, and every stage gets its own relay ports. A stage's deployed functions can reach only one session's databases, so one dev session at a time holds a stage. This also applies to one developer running the same stage in two worktrees or on two machines.

A second `stacktape dev` for a stage that another session holds is refused before it deploys anything. The error names the holder: the user, the host and the project directory. Run it again with [`--take-over`](/cli/dev#--take-over) to move all of the stage's ports to the new session at once. The first session's open database connections, such as a warm function's connection pool, are closed. The first session stops itself with a message that names the new one, so it cannot redeploy functions over the new session's. The deployed functions then reach only the new session's databases.

### AWS permissions

The AWS identity that runs `stacktape dev` needs, besides the usual deployment permissions: `cloudformation:DescribeStacks` on the dev network stack, `ec2:DescribeInstances`, `ec2:StartInstances` on the box, `ssm:DescribeInstanceInformation`, `ssm:StartSession` on the dev box and on the `AWS-StartPortForwardingSession` document, `ssm:TerminateSession`, and `ssm:GetParameters`, `ssm:GetParametersByPath`, `ssm:PutParameter`, `ssm:DeleteParameter` and `ssm:DeleteParameters` on `/stacktape/dev-network/*`, where the relay port leases, their port reservations and the record of which session runs each stage are kept. Without the read, a start elsewhere is refused only after the dev network step; without the delete, starts in another directory or on another machine are refused for up to 3 minutes after a session stops.

When a newer Stacktape version brings a new relay, the first session that finds the box running an older one restarts the relay with SSM Run Command, without stopping the box. Other sessions on the box lose their connections for a few seconds and reconnect on their own. This needs `ssm:SendCommand` on the dev box and on the `AWS-RunShellScript` document, and `ssm:GetCommandInvocation`. Without them, dev mode warns and runs with the older relay, and the next session tries again.

When dev mode generates a missing database password for a `$Secret`, it tags the secret with each dev stage that uses it. Creating it needs `secretsmanager:CreateSecret` and `secretsmanager:TagResource`. `stacktape delete` of a dev stage never deletes the secret: it removes the stage's tag (`secretsmanager:ListSecrets`, `secretsmanager:UntagResource`) and prints `Kept generated secret <name>`. Delete it with [`stacktape secret delete`](/cli/secret-delete) when no stage needs it. A deployment that is not a dev session removes the dev tags, and the secret is then the deployment's. Stacktape 4.0.0-preview.11 and earlier scheduled a deleted stage's generated secrets for deletion; a deployment or dev session that uses a secret scheduled this way restores it (`secretsmanager:RestoreSecret`).

Container workloads that run on your machine use the AWS permissions of their role in the dev stack: dev mode assumes the role with your credentials, so they need `sts:AssumeRole` on it. When your IAM permissions don't allow that, the container's start fails with `AWS_ASSUME_ROLE_NOT_PERMITTED` and the policy statement to add, instead of waiting for AWS. The container roles of the dev stack trust your AWS account only for your own IAM user, or the IAM role of your session (an `aws:PrincipalArn` condition), and no other principal. Credentials of a federated user cannot be named this way; for them, dev mode adds the trust after the deploy, and a container's first start on a new stage can then wait several minutes until AWS accepts it.

The first session in an account and region creates the dev network with CloudFormation, using the credentials of whoever runs it. That identity also needs `ssm:GetParameter` on the public Amazon Linux parameter `/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64`, `cloudformation:ListStackResources` on the dev network stack, and the rights to create the network's VPC, subnets, route tables, internet gateway, security groups, launch template, EC2 instance, IAM role and instance profile (with `iam:PassRole`), and the keeper Lambda function. The box starts before CloudFormation has finished its instance profile, which takes about 2 minutes, and the session attaches the profile once it exists. That needs `ec2:AssociateIamInstanceProfile` on the box and `iam:PassRole` on its role (`stacktape-dev-network-…-BoxRole-…`). When the first session is interrupted before it attaches the profile, the next session in the account and region attaches it, so every developer whose session may come next needs these two rights too. `stacktape dev network` and `stacktape dev network delete` also need `lambda:ListFunctions`, and the deletion needs the rights to delete those resources. While the box runs, the deletion asks it for live sessions over Systems Manager, with the same `ssm:DescribeInstanceInformation`, `ssm:StartSession` and `ssm:TerminateSession` rights as a session.

### Skipping the tunnels

`--no-tunnel` keeps deployed functions away from your local databases for one session; they get no database variables. VPC functions still run in the dev network. To connect functions to deployed databases instead, use `--remote-resources`.

## Using deployed databases

Dev mode uses an isolated dev stack and emulates supported databases locally. When a function needs a real deployed database or Redis resource, pass its name through `--remote-resources`:

```bash
stacktape dev --stage local --region eu-west-1 --remote-resources myDatabase
```

This keeps the dev stack isolated while wiring the selected resource to its deployed AWS counterpart.

## Environment cleanup

When you press `Ctrl+C` or send `SIGTERM`, dev mode stops local workloads, database containers, health monitoring, the dev server, the local proxy, and the dev box tunnels and their Systems Manager session. It clears the timers that warn when temporary credentials expire. The dev TUI lists the workloads, local resources, and tunnels being stopped.

Ending the session leaves the dev stack running. Functions that use local databases keep the dev box address. If dev mode exits unexpectedly, the next start of the same stage ends the Systems Manager session the old one left open.

## Agent mode

Pass `--agent` to run dev mode as a background daemon with a local HTTP API for status, logs, rebuilds, and database queries:

```bash
stacktape dev --stage local --region eu-west-1 --agent
```

For a new agent, Stacktape first looks for a free port from `7331` through `7430`. Pass `--agent-port` to request a specific port. Stop a running agent with [`stacktape dev stop`](/cli/dev-stop):

```bash
stacktape dev stop --agent-port 7331
```

See [agent mode in dev](/using-with-ai/agent-mode-in-dev) for authentication, endpoints, and coding-agent integration.

## Debugging strategies

Because Lambda functions run on AWS during dev mode rather than locally, combine structured logging in the dev TUI with targeted rebuilds (`Ctrl+R`).

### Structured logging

Log JSON objects with a consistent `action` or event field so you can scan them in the dev TUI and filter them later with [`stacktape logs`](/cli/logs):

```typescript
export default async (event: any) => {
  console.info(JSON.stringify({
    action: 'request_received',
    path: event.path,
    method: event.httpMethod
  }));

  try {
    const result = await processRequest(event);
    console.info(JSON.stringify({
      action: 'request_processed',
      statusCode: result.statusCode
    }));
    return result;
  } catch (error) {
    console.error(JSON.stringify({
      action: 'request_failed',
      error: error.message,
      stack: error.stack
    }));
    throw error;
  }
};
```

You can then filter with `--filter "request_failed"` or query with `--query "fields @timestamp, @message | filter @message like /request_failed/"`.

### Testing HTTP-triggered functions

For Lambda functions with [HTTP API Gateway triggers](/resources/triggers/http-triggers), call the endpoint URL shown by dev mode (or in stack outputs) with `curl`, a browser, or any HTTP client while watching logs in the dev TUI.

### Narrowing the feedback loop

Use `--resources <name>` to select a function for rebuilds and log streaming. Add `--watch` to rebuild on save or press `Ctrl+R` to rebuild on demand. Trigger its HTTP route, [SQS queue](/resources/triggers/sqs-events), or [schedule](/resources/triggers/schedule-triggers) and watch the output live in the TUI.

## Dev mode vs deployed-stack debugging

| Aspect | Dev mode (`stacktape dev`) | Deployed stack (`logs`) |
|--------|---------------------------|-------------------------------|
| Log delivery | Streamed in the dev TUI | Follows CloudWatch logs in a terminal by default; `--follow=false` takes a snapshot |
| Code iteration | Ctrl+R in the TUI, or `--watch` | Requires [`stacktape deploy`](/cli/deploy) |
| Database access | Local databases through the dev box, or deployed ones via `--remote-resources` | AWS-deployed databases |
| Interaction model | Interactive TUI with keyboard shortcuts | Follows until stopped, or exits after a snapshot |
| Infrastructure | Dev stack | Full deployed stack |
| Local resources | Docker-based databases on your machine | Not applicable |
| Best for | Active development and fast iteration | Investigating issues in deployed stages |

## FAQ

### Can I set breakpoints in Lambda functions during dev mode?

No. Lambda functions in dev mode run on AWS Lambda, not locally, so you can't attach a local step debugger. Use structured `console.info(JSON.stringify(...))` logs in the dev TUI with targeted `Ctrl+R` rebuilds instead.

### Do my Lambda function's event sources work in dev mode?

Yes, for selected functions. Trigger the function through its real event source (call its HTTP endpoint, send a message to its SQS queue, or wait for its schedule) and watch logs in the dev TUI. See [triggers overview](/resources/triggers/overview).

### Can I debug only some functions while keeping others untouched?

Use `--resources myApi,myWorker` to select functions, or `--skip-resources myWorker` to exclude one. Unselected functions stay in the dev stack without their configured triggers. Use a separate stage if another session needs those triggers.

Stacktape reuses a skipped function's deployed code when it can. It rebuilds the function if it's new, its configuration changed, the stored code is missing or unknown, or it uses legacy shared layers. Startup output explains why. Batch jobs can't be selected or skipped. Omit them in a dev-specific configuration or disable their triggers, and restart dev mode after changing Batch code.

### Why does dev mode refuse to start on my stage?

Dev mode refuses any stack it did not create, regardless of name or status. Use a dedicated stage such as `dev-jane`. A dev stack in `ROLLBACK_COMPLETE` requires explicit deletion before restarting; see [first-time setup](#first-time-setup).

### How do my local databases connect to functions running on AWS?

Through the dev box of your account's dev network: functions connect to the box's private address, and the box forwards each connection to your machine over an encrypted Systems Manager session. See [Connecting to local databases](#connecting-to-local-databases).

### How much does running dev mode cost?

Standard AWS charges apply to resources deployed in the dev stack (Lambda invocations, API Gateway requests, and any `--remote-resources`). The dev box costs about $0.01 per hour while a session runs and about $0.75 per month while stopped. Locally emulated databases run in Docker on your machine and incur no AWS database charges. CloudWatch Logs Insights queries (`stacktape logs --query`) are billed by AWS based on data scanned.

### How do I view logs from a Lambda function that's already deployed?

Run [`stacktape logs`](/cli/logs) with the function name and `--stage`. For Standard log groups, a terminal shows up to 100 events from the last hour and follows new lines by default. Pass `--follow=false` for a snapshot. Piped, redirected, and agent runs take snapshots unless you pass `--follow`. Use `--filter` for Standard log groups or `--query` for Logs Insights, or view logs in the [Stacktape Console](/stacktape-console/console-overview).
