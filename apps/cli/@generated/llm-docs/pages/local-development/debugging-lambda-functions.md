# Debugging Lambda Functions

During active development, [`stacktape dev`](/local-development/dev-mode-overview) runs your Lambda functions on real AWS Lambda with live log streaming in the dev TUI and targeted rebuilds (`Ctrl+R` or `--watch`) without a full CloudFormation deploy. For already-deployed stages, you can invoke functions and read their logs directly in the Stacktape Console or with [`stacktape logs`](/cli/logs).

## Starting dev mode

Run [`stacktape dev`](/cli/dev) to pick resources interactively, or pass `--resources` / `--skip-resources`:

```bash
stacktape dev --stage local --region eu-west-1 --resources all
```

```bash
stacktape dev --stage local --region eu-west-1 --resources myApi,myWorker
```

```bash
stacktape dev --stage local --region eu-west-1 --skip-resources myWorker
```

Any [Lambda function](/resources/compute/lambda-function) in your config appears in the picker:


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
    resources: {
      api
    }
  };
});
```


`memory` defaults to `1024 MB` (CPU scales proportionally) and `timeout` defaults to `20s`.

### First-time setup

The first start deploys a minimal dev stack; later starts reuse it unless cloud config or images change. Always use a dedicated stage name (`dev`, `dev-local`, `dev-jane`).


> **Warning:** Dev mode never updates or deletes a stack it did not create, regardless of name or status. Running `stacktape dev --stage production` against an existing production deployment is rejected. If a dev stack fails its very first create (`ROLLBACK_COMPLETE`), delete it explicitly before restarting.


If your config includes `beforeDev` [hooks](/configuration/hooks-and-scripts) with a `scriptName`, dev mode displays them in the TUI during startup.

## Rebuilds and live logs in dev mode

Edit your handler locally and press `Ctrl+R` in the TUI (or start with `--watch`) to redeploy just that function while watching live logs and stack traces in the TUI.

| Key | Action |
|---|---|
| `Ctrl+R` | Rebuild one workload (pick by number when several run) |
| `Ctrl+A` | Rebuild all workloads |
| `Tab` | Switch between Overview and Logs |
| `Ctrl+C` | Stop dev mode, local containers, and dev-box tunnels |

Ending the session leaves the dev stack in AWS (and keeps the dev box address on functions that use local databases). If a session crashes, the next start of that stage cleans up the stale Systems Manager session.

### Structured logging

Because Lambda runs on AWS rather than under a local step debugger, log JSON objects with a consistent `action` field so you can scan them in the TUI and filter them later:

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

## Debugging deployed functions

### In the Console

- **Invoke a function:** open **Projects → `<project>` → `<stage>` → `<function>` → Invoke**. Edit a test event (or HTTP method/path/body), send it, and inspect **Response**, timing, and **Logs of this run** (with an **Open in Logs** link filtered by request ID).
- **Read logs:** open **Observability → Logs** (or the function's **Logs** tab) and switch between **History** and **Live tail**.


### With the CLI

Use [`stacktape logs`](/cli/logs) to follow or query CloudWatch logs from your terminal:

```bash
stacktape logs myApi --stage production --region eu-west-1
```

```bash
stacktape logs myApi --stage production --region eu-west-1 --since 30m
```

```bash
stacktape logs myApi --stage production --region eu-west-1 --filter "ERROR"
```

```bash
stacktape logs myApi --stage production --region eu-west-1 --query "fields @timestamp, @message | filter @message like /error/ | sort @timestamp desc | limit 20"
```

For Standard log groups, a terminal prints up to `100` events from the last hour and follows new lines (`--follow=false` takes a snapshot; `--raw` outputs JSON). Infrequent Access log groups support snapshots via `--query` only.


> **Warning:** CloudWatch Logs Insights queries (`--query`) are billed by AWS per GB scanned. Use narrow `--since`/`--until` windows on high-volume functions.


## Connecting to local databases

Deployed dev functions reach your [local Docker databases](/local-development/local-databases) through the **dev box**, using the same `STP_*` variables from `connectTo` or `$ResourceParam`.

The [picture in the dev mode overview](/local-development/dev-mode-overview) shows the whole path. Key details and limits:

- **Trust boundary:** nothing is exposed on the internet, and relay ports admit only dev functions. Every dev function in the same AWS account's dev network can reach every developer's relay ports, and local DB passwords appear in the dev Lambda environment. Use separate AWS accounts if developers must not reach each other's local databases.
- **Reconnect window:** a relay port stays open for 2 minutes after a session ends, and incoming connections wait up to 30 seconds for a restarting session before closing.
- **Speed:** each query adds one round trip to your AWS region (~45 ms from Central Europe to `eu-west-1`), and SSM caps bulk transfers at ~0.7 MB/s (~7s for 5 MB). Seed large datasets directly from your laptop.
- **Skip or override:** pass `--no-tunnel` to omit local database tunnels for a session, or `--remote-resources <name>` to wire a function to a deployed AWS database instead:

```bash
stacktape dev --stage local --region eu-west-1 --remote-resources myDatabase
```

### The dev network

The first `stacktape dev` that needs it creates one shared **dev network** per AWS account and region (~5 minutes including the first dev stack); every later session reuses it.

- **Contents:** a shared VPC with private subnets and one security group (for functions using local databases or `joinDefaultVpc: true`), plus the **dev box** (`t4g.nano` EC2 instance acting as relay and NAT). Exception: a dev stage deploying its own VPC resource (such as a `dev.remote` database) keeps its VPC functions in that stage's VPC, where they can't reach local databases.
- **Cost and auto-stop:** ~$0.01/hr while a session runs. It stops itself 30 minutes after the last session ends (~$0.75/month stopped for disk and SSM parameter) and restarts automatically on the next `stacktape dev` (~30s). While stopped, dev-network functions have no internet access.
- **Manage:** inspect with [`stacktape dev network`](/cli/dev-network) or remove with `stacktape dev network delete`.

### Several developers

Each developer uses their own stage, and the dev box gives every stage its own relay ports:


Only one session can hold a stage at a time; a second start refuses and names the current holder (user, host, directory). Re-run with [`--take-over`](/cli/dev#--take-over) to move the stage's ports to your session and stop the previous one.

### AWS permissions

Beyond normal deploy permissions, `stacktape dev` needs:

| Capability | Required IAM permissions |
|---|---|
| **Dev box & tunnels** | `cloudformation:DescribeStacks` (dev network stack), `ec2:DescribeInstances`, `ec2:StartInstances`, `ssm:DescribeInstanceInformation`, `ssm:StartSession` (dev box + `AWS-StartPortForwardingSession`), `ssm:TerminateSession`, and `ssm:GetParameters` / `GetParametersByPath` / `PutParameter` / `DeleteParameter` / `DeleteParameters` on `/stacktape/dev-network/*` |
| **Relay auto-update** | `ssm:SendCommand` (dev box + `AWS-RunShellScript`) and `ssm:GetCommandInvocation` (without these, dev mode warns and runs the older relay) |
| **Generated DB secrets** | `secretsmanager:CreateSecret`, `TagResource`, `ListSecrets`, `UntagResource`, `RestoreSecret`. `stacktape delete` on a dev stage removes only the stage tag and prints `Kept generated secret <name>`; delete unused ones with [`stacktape secret delete`](/cli/secret-delete). |
| **Local container AWS roles** | `sts:AssumeRole` on the dev stack's container roles (scoped by `aws:PrincipalArn` to your IAM user or session role; federated users fall back to post-deploy trust update) |
| **First-time network creation & deletion** | `ssm:GetParameter` (`/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64`), `cloudformation:ListStackResources`, VPC/EC2/IAM/Lambda creation permissions (`ec2:AssociateIamInstanceProfile` and `iam:PassRole` on the box role are needed by any developer who may attach the profile after an interrupted first start), plus `lambda:ListFunctions` for `stacktape dev network` / `delete` |

## Agent mode

Run dev mode as a background daemon with a local HTTP API (ports `7331`–`7430`) for coding agents and scripts:

```bash
stacktape dev --stage local --region eu-west-1 --agent
```

```bash
stacktape dev stop --agent-port 7331
```

See [Agent mode in dev](/using-with-ai/agent-mode-in-dev).

## Dev mode vs deployed debugging

| | Dev mode (`stacktape dev`) | Deployed stack (Console / `stacktape logs`) |
|---|---|---|
| **Logs** | Streamed live in the dev TUI | Console **Logs** (**History** / **Live tail**) or `stacktape logs` |
| **Code changes** | `Ctrl+R` or `--watch` | [`stacktape deploy`](/cli/deploy) |
| **Test runs** | Trigger real event sources (HTTP, SQS, schedule) | Console **Invoke** tab or real event sources |
| **Databases** | Local Docker via dev box, or `--remote-resources` | Deployed AWS databases |

## FAQ

### Can I set breakpoints in Lambda functions during dev mode?

No. Functions run on AWS Lambda rather than locally, so you can't attach a local step debugger. Use structured JSON logs in the dev TUI with `Ctrl+R` rebuilds instead.

### Do my Lambda function's event sources work in dev mode?

Yes, for selected functions. Call its HTTP endpoint, push a message to its SQS queue, or wait for its schedule and watch the output live in the TUI. See [triggers overview](/resources/triggers/overview).

### Can I debug only some functions while keeping others untouched?

Yes. Pass `--resources myApi,myWorker` or `--skip-resources myWorker`. Unselected functions stay in the dev stack without their triggers and reuse their deployed code when possible (Batch jobs can't be selected or skipped; restart dev mode after changing Batch code).

### How much does running dev mode cost?

Standard AWS charges apply to dev-stack Lambda invocations, API Gateway requests, and any `--remote-resources`. The dev box costs ~$0.01/hr while running (~$0.75/month stopped), and local Docker databases incur no AWS charges.
