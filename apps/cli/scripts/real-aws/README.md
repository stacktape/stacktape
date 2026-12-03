# Real AWS canaries

These runners test behavior that local and emulator tests cannot prove. They create billable resources and are never
part of `pnpm check` or a normal release.

The project qualification runner selects these canaries as explicit deployment archetypes. See
[`../../../../docs/project-qualification.md`](../../../../docs/project-qualification.md) for the package-broadly,
deploy-selectively strategy and commands.

## Guardrails

The runners support Windows, Linux, and macOS. Every runner refuses implicit credentials, AWS endpoint overrides, unsafe
project names, and an account-id mismatch.

Before starting:

1. Use STS to confirm the exact account and region.
2. Confirm that the account is disposable. A production account named “dev” is not disposable.
3. Choose a unique project name and owner for this run.
4. List existing stacks and confirm the name is unused.
5. Keep the state file if the process is interrupted; it is the recovery identity.

Never weaken these checks to make a canary run on a convenient machine or account.

## Packaging canary

This deploys the Lambda fixture in `_test-stacks/packaging-smoke` (two functions sharing a layer, one packaged on its
own), invokes it, proves an exact redeploy is a no-op, changes one environment value without changing code/layer
identity, and deletes the stack and owned log groups. It also checks that no deployed function or layer ZIP carries a
`.map`, that the deployment bucket holds their map bundles without source code, and that a deliberate error (`?fail=1`),
logged by the real Lambda runtime from the layer and from a bundle, maps through those bundles to its source line, in an
execution environment that started after the function's `LastModified`. When the organization has several connected
accounts, set `STP_AWS_CANARY_AWS_ACCOUNT` to the connection name of the expected account.

```sh
export STACKTAPE_API_KEY='<development API key>'
export STP_AWS_CANARY_DEPLOY=1
export STP_AWS_CANARY_CONFIRM_DISPOSABLE=this-is-a-disposable-test-account
export STP_AWS_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_CANARY_CREDENTIAL_MODE=profile
export STP_AWS_CANARY_PROFILE='<profile>'
export STP_AWS_CANARY_PROJECT_NAME="v4canary-$(date -u +%s)"
export STP_AWS_CANARY_OWNER="local-$(date -u +%s)"
pnpm --filter @stacktape/cli run test:real-aws-canary
```

## Alias publication canary

This deploys `_test-stacks/alias-publication` (one Node.js function behind a CodeDeploy alias) through the source CLI
(`pnpm dev:cli`, which reads `STACKTAPE_API_KEY` from `apps/cli/.env.local` in dev mode). It changes only the function's
environment value and requires the alias to serve it from a newly published version. It then deploys a change
CloudFormation rejects while creating it (the fixture adds an impossible queue when `STP_AWS_ALIAS_CANARY_BREAK=1`),
requires the CLI to report the failure and the stack to roll back with the alias, versions and template untouched,
redeploys unchanged from that state and requires no new version, deletes the stack, and verifies that the stack, its
deployment bucket, functions and log groups are gone. Its account preflight takes the expected account from the
environment and refuses any other account; it has no disposable-account confirmation, so run it only where the owner has
authorized a unique disposable stack. The CLI deploys through the single active Stacktape connection to that account,
found with `info:whoami`: an organization with several connections needs `--awsAccount`, and a privileged connection
gives the CLI Stacktape-issued credentials instead of the profile's.

```sh
export STP_AWS_ALIAS_CANARY_DEPLOY=1
export STP_AWS_ALIAS_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_ALIAS_CANARY_PROFILE='<profile>'
export STP_AWS_ALIAS_CANARY_OWNER="local-alias-$(date -u +%s)"
export STP_AWS_ALIAS_CANARY_STATE_FILE="$(pwd)/.stacktape-alias-canary-${STP_AWS_ALIAS_CANARY_OWNER}.json"
pnpm test:aws --aws-scenario=lambda-alias-configuration-update
```

The project name defaults to a new `v4aliascanary-` name and the region to `eu-west-1`. If cleanup does not finish, the
canary prints one exact `--cleanup-only` command for the same run.

## Durable workflows canary

`test:real-aws-durable-workflows-canary` (scenario `durable-workflows`) writes a YAML project with one
`durable-workflow` (its handler uses `@aws/durable-execution-sdk-js`, installed with npm) into a temporary folder and
drives it with the source CLI. The CLI runs without a Stacktape account: it gets an empty temporary home, so no stored
login applies, and AWS credentials come from the profile. The scenario:

1. deploys, and requires `DurableConfig` on the function and a `stp-live` version described as this deploy;
2. starts a run that holds at a callback, changes only the handler code and deploys again. The deploy must take the fast
   path and publish a version described as the second deploy. The run must still be held once the alias serves the new
   version; then the canary releases it;
3. requires a new run to use the new code and the held run to finish both of its steps on the old version;
4. deploys through CloudFormation right after the fast deploy (`--fullDeploy`) and requires a new run to use the current
   code;
5. fails a run and requires four things: the service Lambda's minute check counts it (`Stacktape/DurableWorkflows`
   `FailedRuns`) as one datapoint of 1 at the minute the run ended, the built-in failed-runs alarm goes to ALARM, and
   the alarm's expression still counts the run when AWS's `DurableExecutionFailed` metric is replaced by one without
   data (AWS does not emit it for every failed run). The report records whether AWS's metric arrived and the service
   Lambda's billed durations;
6. starts a waiting run and requires `stacktape delete` without `--autoConfirmOperation` to refuse and name it;
7. deletes the stack and verifies that the stack, the deployment bucket and image repository, the function (Lambda
   deletes a durable function asynchronously) and log group are gone. The CLI creates the bucket and repository outside
   CloudFormation; the canary records their names before the first deploy, and when `stacktape delete` fails it deletes
   the stack directly and then them, after checking their owner tag.

It uses the alias canary's guardrails with the `STP_AWS_DW_CANARY_` prefix and an `stp-dw-` project name tagged
`owner=durable-workflows`. A run takes about 10 minutes; most of it is the deploys and the alarm.

```sh
export STP_AWS_DW_CANARY_DEPLOY=1
export STP_AWS_DW_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_DW_CANARY_PROFILE='<profile>'
export STP_AWS_DW_CANARY_OWNER="local-dw-$(date -u +%s)"
export STP_AWS_DW_CANARY_STATE_FILE="$(pwd)/.stacktape-dw-canary-${STP_AWS_DW_CANARY_OWNER}.json"
export STP_AWS_DW_CANARY_REPORT="$(pwd)/.stacktape-dw-canary-${STP_AWS_DW_CANARY_OWNER}.report.json"
pnpm test:aws --aws-scenario=durable-workflows
```

## NAT instance canaries

Two runners for `stackConfig.nat` on `_test-stacks/nat-instance` (one VPC function that returns the public IP its
request left through, so every call names the zone that served it). Both use the alias canary's guardrails and
environment contract with the `STP_AWS_NAT_CANARY_` prefix, and both delete the stack and verify with AWS that the
stack, NAT interfaces, Elastic IPs, instances, heartbeat parameters, function and log groups are gone.

- `test:real-aws-nat-canary` (scenario `nat-instance-failover`): deploys `ha-ec2`, terminates one instance while
  invoking every two seconds and measures the reroute, the replacement and the failed-call window, then runs a rolling
  replacement (a new `instanceSize`) and an unchanged redeploy.
- `test:real-aws-nat-switch-canary` (scenario `nat-kind-switch`): deploys `gateway`, switches to `ha-ec2` (the VPC,
  subnets and route tables must survive, the gateways must be gone), breaks forwarding on one instance so the heartbeat
  and probe path has to recover, then switches to `ec2`.

```sh
export STP_AWS_NAT_CANARY_DEPLOY=1
export STP_AWS_NAT_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_NAT_CANARY_PROFILE='<profile>'
export STP_AWS_NAT_CANARY_OWNER="local-nat-$(date -u +%s)"
export STP_AWS_NAT_CANARY_STATE_FILE="$(pwd)/.stacktape-nat-canary-${STP_AWS_NAT_CANARY_OWNER}.json"
export STP_AWS_NAT_CANARY_REPORT="$(pwd)/.stacktape-nat-canary-${STP_AWS_NAT_CANARY_OWNER}.report.json"
pnpm test:aws --aws-scenario=nat-instance-failover
```

Each run takes 25 to 35 minutes and two `t4g.nano` or `t4g.micro` instances (plus two NAT gateways for the first few
minutes of the switch scenario). The report records every measured window. A NAT instance that fails to boot tags itself
with `stacktape:nat-failure` and the reason; the report's cleanup section lists those tags. Set
`STP_AWS_ALIAS_CANARY_TERMINAL_FIRST_DEPLOY=1` to run the first deploy in a terminal (`script`) from this repository's
GitHub checkout. That deploy creates the stack, so it must offer CI/CD setup ("Set up automatic deployments on push to
..."). The canary presses Ctrl+C at the offer without answering it and continues as usual.

## Container fast-deploy canary

`test:real-aws-container-canary` (scenario `container-fast-deploy-serving`) deploys
`_test-stacks/container-fast-deploy`: a small Node.js web service behind an application load balancer and the same
service behind an HTTP API Gateway with a container health check. Each measurement changes only the release string in
the server source and deploys again, which takes the fast path (RegisterTaskDefinition and UpdateService). While the
deploy runs, the canary polls ECS, the target group, Cloud Map and both public URLs, and it writes one timeline per
service to the report: image build and push, task definition registration, UpdateService, task creation, image pull and
container start (from the task timestamps), target and Cloud Map health, when Cloud Map's `DiscoverInstances` returns
the new task as API Gateway calls it, the first response with the new release, when the CLI reported the service
updated, and when the old tasks drained and stopped. A measurement fails when the CLI reported a service updated more
than a second before it served the new release, or when any probe failed.

It uses the alias canary's guardrails and environment contract with the `STP_AWS_CONTAINER_CANARY_` prefix, and cleanup
verifies that the stack, deployment bucket, image repository and log groups are gone. `--keep` leaves the stack in place
after the measurements and prints the cleanup command; `--reuse` measures again on that stack, for example with another
CLI revision checked out. `STP_AWS_CONTAINER_CANARY_MEASUREMENTS` (default 2) and `STP_AWS_CONTAINER_CANARY_LABEL` name
the measurements in the report. A run with two measurements takes about 20 minutes; the load balancer and two 0.25 vCPU
Fargate tasks are the main cost.

```sh
export STP_AWS_CONTAINER_CANARY_DEPLOY=1
export STP_AWS_CONTAINER_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_CONTAINER_CANARY_PROFILE='<profile>'
export STP_AWS_CONTAINER_CANARY_OWNER="local-ctr-$(date -u +%s)"
export STP_AWS_CONTAINER_CANARY_STATE_FILE="$(pwd)/.stacktape-container-canary-${STP_AWS_CONTAINER_CANARY_OWNER}.json"
export STP_AWS_CONTAINER_CANARY_REPORT="$(pwd)/.stacktape-container-canary-${STP_AWS_CONTAINER_CANARY_OWNER}.report.json"
pnpm test:aws --aws-scenario=container-fast-deploy-serving
```

## Release command canary

`test:real-aws-release-command-canary` (scenario `release-command-serving`) deploys `_test-stacks/release-command`, a
web service whose health check needs the table its release command creates, a worker and a private Postgres database,
`_test-stacks/release-command-variants`, with EC2 capacity from zero, a side container and a `js-bundle` service, and
`_test-stacks/release-command-extras`, with a Python code-swap service and a blue/green service. Each scenario asserts
from outside what ran and which release serves: a first deploy, a skipped command, a migration on the fast path, failing
commands on both paths, a failure after the command, `stacktape rollback`, concurrent deploys that wait for each other,
a deploy right after a killed one on both a regular and a code-swap stack (it waits for the lock and for the killed
deploy's command), a code-swap repair cancelled with Ctrl+C and repaired again by the next deploy, a timeout, adding and
removing the setting, `--skipReleaseCommand`, and a deploy that races a stack delete.

The `lock` stack (`_test-stacks/stack-lock`, one function) covers the stack lock in about 20 minutes: racing first
deploys of a new stage, fast and CloudFormation deploys, a rollback and a delete that wait for a running deploy, Ctrl+C
while waiting, deploys killed during CloudFormation and during a fast deploy and taken over after the lease, a
`beforeDeploy` hook that runs a command on its own stack, and a failing `afterDeploy` hook, which fails the command but
leaves the finished deployment live and unlocked. A second copy of the project plays a second CI job, and a
`beforeDeploy` hook that sleeps holds the lock long enough for the second command to find it held. Every command's full
output is kept in `<owner>-logs` next to the state file.

The `function` stack (`_test-stacks/release-command-function`, a function in the VPC and a private Postgres database)
covers a function's release command: a first deploy where the function answers only when its tables exist, a code change
that skips the command and its image on the fast path, a migration that builds the image and runs through CloudFormation
before the new code, and a failing command that leaves the old code serving.

It uses the alias canary's guardrails and environment contract with the `STP_AWS_RELEASE_CANARY_` prefix. The stacks run
in parallel and a full run takes about an hour, which is the `database` stack.
`STP_AWS_RELEASE_CANARY_ONLY=database|variants|extras|lock|function` runs one stack. The canary builds the CLI's
development artifacts once before its first command, so concurrent commands don't rebuild them in the same folder.
`STP_AWS_RELEASE_CANARY_LONG=1` adds a wait past the 15-minute Lambda limit to the `variants` stack, which finishes
early enough to absorb it.

```sh
export STP_AWS_RELEASE_CANARY_DEPLOY=1
export STP_AWS_RELEASE_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_RELEASE_CANARY_PROFILE='<profile>'
export STP_AWS_RELEASE_CANARY_OWNER="local-rel-$(date -u +%s)"
export STP_AWS_RELEASE_CANARY_STATE_FILE="$(pwd)/.stacktape-release-canary-${STP_AWS_RELEASE_CANARY_OWNER}.json"
export STP_AWS_RELEASE_CANARY_REPORT="$(pwd)/.stacktape-release-canary-${STP_AWS_RELEASE_CANARY_OWNER}.report.json"
pnpm test:aws --aws-scenario=release-command-serving
```

## Database resize canary

`test:real-aws-database-resize-canary` (scenario `database-resize-short-pause`) creates one disposable stack per
variant, each with one `relational-database`, through the source CLI without a Stacktape account: Aurora PostgreSQL
(fixed size to Serverless v2 and back), Aurora MySQL with a writer and a reader (both to a larger size), RDS PostgreSQL
single-AZ, Multi-AZ and with a read replica, and RDS MySQL. The variants run in parallel, on the smallest instance
classes. For each variant it:

1. deploys the database and starts a probe (`database-write-probe.ts`) that writes a row every 200 ms through the public
   endpoint, reachable only from this machine's IP address;
2. changes the size in the config and runs `stacktape deploy --databaseResize short-pause`. The CLI is killed right
   after chosen steps and started again, alternating between `deploy` and `database resize`, so across the variants
   every step is interrupted at least once;
3. requires one healthy writer on the new size, at least as many rows as acknowledged writes, a longest write pause
   under 30 s on Aurora (recorded for RDS), deletion protection and tags on the result, no drift of the database's
   CloudFormation resources, and a following deploy that does not touch the database;
4. on RDS, requires the previous instance kept and recorded with a restore window that starts before the resize, deletes
   it with `database resize --finish` and requires its automated backups retained. One variant restores those backups to
   a time before the switch and reads the probe's rows; the Multi-AZ variant leaves the previous instance for
   `stacktape delete` to remove;
5. deletes each stack and verifies that no instance, cluster, snapshot, retained backup, Blue/Green deployment,
   deployment bucket or image repository of the run is left.

Every 20 seconds it also writes what AWS reports for the run's databases to `<state file>.d/<variant>-aws.jsonl`; the
recorded responses under `src/domain/database-resize/recorded` come from there. The same folder has each variant's CLI
output and probe logs. A full run takes about 1.5 hours and costs a few dollars. `STP_AWS_DBRESIZE_CANARY_ONLY` selects
a comma-separated subset of `aurora-postgres`, `aurora-mysql`, `rds-postgres`, `rds-postgres-multi-az`,
`rds-postgres-replica` and `rds-mysql`.

It checks the expected account and takes the profile from the environment like the alias canary, and it has no
disposable-account confirmation: run it only where the owner has authorized unique disposable stacks.

```sh
export STP_AWS_DBRESIZE_CANARY_DEPLOY=1
export STP_AWS_DBRESIZE_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_DBRESIZE_CANARY_PROFILE='<profile>'
export STP_AWS_DBRESIZE_CANARY_OWNER="local-dbresize-$(date -u +%s)"
export STP_AWS_DBRESIZE_CANARY_STATE_FILE="$(pwd)/.stacktape-dbresize-canary-${STP_AWS_DBRESIZE_CANARY_OWNER}.json"
export STP_AWS_DBRESIZE_CANARY_REPORT="$(pwd)/.stacktape-dbresize-canary-${STP_AWS_DBRESIZE_CANARY_OWNER}.report.json"
pnpm test:aws --aws-scenario=database-resize-short-pause
```

The state file holds the generated database passwords of the run, with file mode 0600; delete it once cleanup is
verified. If cleanup does not finish, the canary prints one exact `--cleanup-only` command.

## Dev-mode canary

This runs the `stacktape dev` loop on `_test-stacks/dev-mode` (a container API, local PostgreSQL and Redis containers,
and a hosting-bucket dev server with a detached watcher) through the source CLI. The first session deploys the dev
stack; the others reuse it. The sessions cover agent mode with an edit and `POST /rebuild/api`, `dev:stop --agentPort`,
terminal sessions (PTY) ended by Ctrl+C and by SIGTERM, `--watch`, occupied default ports with SIGTERM to the agent, a
workload that crashes on start, and an unknown `--resources` name. After every session no process, container or port it
started may remain; a Docker command that fails counts as a failure, not as "no containers". Linux only; Docker must be
running. Like the alias canary it reads the API key from `apps/cli/.env.local` and uses the single active Stacktape
connection to the expected account. Run it in a disposable test account, such as the `stacktape-e2e` profile. A run
takes about 10 minutes, most of it the dev-stack deploy.

```sh
export STP_AWS_DEV_CANARY_DEPLOY=1
export STP_AWS_DEV_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_DEV_CANARY_PROFILE='<profile>'
export STP_AWS_DEV_CANARY_OWNER="local-dev-$(date -u +%s)"
export STP_AWS_DEV_CANARY_STATE_FILE="$(pwd)/.stacktape-dev-canary-${STP_AWS_DEV_CANARY_OWNER}.json"
pnpm test:aws --aws-scenario=dev-mode-local-loop
```

`STP_AWS_DEV_CANARY_SCENARIOS` selects a comma-separated subset; `first-run-agent` must come first. If cleanup does not
finish, the canary prints one exact `--cleanup-only` command.

## HTTP API container continuity

The container canary also supports a minimal Node service behind an HTTP API → VPC link → Cloud Map, without a load
balancer, application health check, code-swap runtime or application shutdown sleep. It logs the AWS-side times at which
it listens and handles SIGTERM. It disables the HTTP server's idle keep-alive timeout to isolate retirement from backend
idle-socket races; the SIGTERM handler still closes the server immediately. With an authenticated source CLI, set the
container canary's guarded account/profile, owner and absolute state/report paths described in
`container-fast-deploy-canary.ts`, plus:

```sh
export STP_AWS_CONTAINER_CANARY_HTTP_API_ONLY=1
export STP_AWS_CONTAINER_CANARY_MEASUREMENTS=10
pnpm --filter @stacktape/cli run test:real-aws-container-canary
```

The runner warms the public connection before each measurement. Traffic continues until the old tasks have stopped and
the new release has answered alone for 15 seconds. The report's per-release evidence files retain each probe,
application clock samples, routing observations and ECS timestamps. Use application response times, CloudWatch
application/access logs and CloudTrail registration/deregistration events for cross-machine correlation; a laptop's
monotonic clock may drift. An HTTP 503 proves a server response, while a client timeout alone does not prove an AWS
failure. Keep the fixture's immediate SIGTERM close: an application sleep would hide a regression in the platform's
retirement delay. Cleanup and `--cleanup-only` follow the same owned-state contract as the other container canary mode.

## Scoped access canary

This deploys `_test-stacks/scoped-access`: one function behind an HTTP API, two DynamoDB tables, two buckets and a
queue. It proves what only real IAM and CloudFormation show:

- `connectTo` grants exactly its targets, and the unconnected table and bucket are denied;
- an update that moves `connectTo` to other targets revokes the removed ones and injects only the matching `STP_*`
  variables;
- a `$Secret()` reference serves the value pinned at deploy time, and the next deploy serves a rotated value;
- a route added by the update answers through the real API, and the default `*.stacktape-app.com` domain serves the
  function.

The canary creates its own tagged Secrets Manager secret, deletes the stack with the CLI and then verifies that the
stack, buckets, tables, queue, functions, roles, repository, API, log groups and secret are gone. The default domain
must stop resolving at its zone's authoritative name servers; a dangling record would point at a deleted API Gateway
domain that anyone could claim. The same account-preflight and connection rules as the alias canary apply. A run takes
about five minutes.

```sh
export STP_AWS_SCOPED_CANARY_DEPLOY=1
export STP_AWS_SCOPED_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_SCOPED_CANARY_PROFILE='<profile>'
export STP_AWS_SCOPED_CANARY_OWNER="local-scoped-$(date -u +%s)"
export STP_AWS_SCOPED_CANARY_STATE_FILE="$(pwd)/.stacktape-scoped-canary-${STP_AWS_SCOPED_CANARY_OWNER}.json"
pnpm test:aws --aws-scenario=lambda-http-api-scoped-access
```

## Alarm notifications canary

`test:real-aws-alarm-notifications-canary` (scenario `alarm-inline-channels-in-account`) deploys
`_test-stacks/alarm-notifications`: a function whose `lambda-error-rate` alarm notifies Microsoft Teams, Discord and a
signed webhook with a header, all pointing at a receiver function URL that stores each request in a bucket. The canary
points the stack's service Lambda at the same receiver as its Console API. It makes the function fail, waits for the
alarm to fire and to recover on its own, and requires one firing and one recovery message per channel, the webhook
signed with the `$Secret` value, and Console reports that name no channel and carry none of the run's random channel
values. It then replays the firing event to the service Lambda as EventBridge built it and requires no channel to hear
it again, checks the six "sent" delivery markers in the deployment bucket, and deletes the stack and the secret. A run
takes about 12 minutes; it uses only Lambda, S3, CloudWatch and EventBridge. Slack and email are covered by the helper
Lambda's tests, not here. Delete the Console project afterwards with
`pnpm dev:cli project:delete --projectName <project> --yes`.

```sh
export STP_AWS_ALARM_CANARY_DEPLOY=1
export STP_AWS_ALARM_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_ALARM_CANARY_PROFILE='<profile>'
export STP_AWS_ALARM_CANARY_OWNER="local-alarm-$(date -u +%s)"
export STP_AWS_ALARM_CANARY_STATE_FILE="$(pwd)/.stacktape-alarm-canary-${STP_AWS_ALARM_CANARY_OWNER}.json"
export STP_AWS_ALARM_CANARY_REPORT="$(pwd)/.stacktape-alarm-canary-${STP_AWS_ALARM_CANARY_OWNER}.report.json"
pnpm test:aws --aws-scenario=alarm-inline-channels-in-account
```

## Static site canary

This deploys `_test-stacks/static-site`: one hosting bucket behind CloudFront, with no build step. The canary writes the
fixture's ignored `site/` directory before each deploy. CloudFront must serve the first page and then a cached copy of
it. After a redeploy with new content, the first request must return the new page. The canary then deletes the stack and
verifies that the stack, distribution, buckets, functions, roles and default domain are gone. It also checks what custom
resources create outside the stack: the two Lambda@Edge functions in `us-east-1`, their roles, their log groups in every
regional edge-cache region, and the `us-east-1` edge deployment bucket. Anything the stack deletion left there fails the
run, after the canary removes it. A run takes about fifteen minutes.

AWS deletes a replicated Lambda@Edge function only after CloudFront has removed its replicas, usually 40 to 60 minutes
after the distribution's deletion, and the product deliberately leaves such a function behind. The canary treats it as
deferred cleanup: it records the function as `pendingEdgeFunctions` in the state file, reports the run as passed with
`cleanupPending` in the report, and prints the exact `--cleanup-only` command. Run that command later with the same
environment; it deletes the pending functions and verifies they are gone, and exits nonzero while AWS still refuses. A
leftover role, log group, bucket or stack resource still fails the run.

```sh
export STP_AWS_STATIC_CANARY_DEPLOY=1
export STP_AWS_STATIC_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_STATIC_CANARY_PROFILE='<profile>'
export STP_AWS_STATIC_CANARY_OWNER="local-static-$(date -u +%s)"
export STP_AWS_STATIC_CANARY_STATE_FILE="$(pwd)/.stacktape-static-canary-${STP_AWS_STATIC_CANARY_OWNER}.json"
pnpm test:aws --aws-scenario=hosting-bucket-cdn-update
```

## Batch job canary

`test:real-aws-batch-canary` (scenario `batch-job-sqs-run`) deploys `_test-stacks/batch-job`: an SQS queue and a batch
job whose js-bundle image the deploy pushes to the stack's private ECR repository. It checks that the compute
environments are valid and use Amazon Linux 2023, sends a message, and waits until the job succeeds with the message in
its log and the launch template's 100 GB root volume. It then deploys a queue whose `DelaySeconds` is a fraction: the
CLI must name the resource, property path and reason from CloudFormation's pre-deployment validation, and the stack must
roll back. Deletion is verified for the stack, compute environments, job queues, state machine, functions, roles, queue,
image repository, VPC and log groups. A run takes 10 to 15 minutes and one small EC2 instance for a few minutes, and
needs Docker for the image build.

```sh
export STP_AWS_BATCH_CANARY_DEPLOY=1
export STP_AWS_BATCH_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_BATCH_CANARY_PROFILE='<profile>'
export STP_AWS_BATCH_CANARY_OWNER="local-batch-$(date -u +%s)"
export STP_AWS_BATCH_CANARY_STATE_FILE="$(pwd)/.stacktape-batch-canary-${STP_AWS_BATCH_CANARY_OWNER}.json"
pnpm test:aws --aws-scenario=batch-job-sqs-run
```

## Tunnel canary

`test:real-aws-tunnel-canary` (scenario `tunnel-public-endpoint`) runs `stacktape tunnel` from source without a
Stacktape account (an empty home, credentials from the profile) against a local server. It measures the time to create
the endpoint and to connect again, the latency of a trivial handler (p50, p95) and of the offline page, a 5 MB response
(random and compressible), server-sent events that must arrive one by one, and 100 concurrent requests. It checks that a
second session is refused, `--take-over` stops the first one, Ctrl+C takes the tunnel offline at once, a killed session
goes offline when its lease ends, the password from `STACKTAPE_TUNNEL_PASSWORD` is required, and an endpoint with an
older contract version and ingress is updated in place with the same URL. It reads the CloudWatch metrics of 1,000
requests and prices them per million requests. Cleanup runs `stacktape tunnel delete` and verifies that the stack,
function, log group, queue and table are gone. A run takes about 15 minutes and costs well under a cent.

```sh
export STP_AWS_TUNNEL_CANARY_DEPLOY=1
export STP_AWS_TUNNEL_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_TUNNEL_CANARY_PROFILE='<profile>'
export STP_AWS_TUNNEL_CANARY_OWNER="local-tunnel-$(date -u +%s)"
export STP_AWS_TUNNEL_CANARY_STATE_FILE="$(pwd)/.stacktape-tunnel-canary-${STP_AWS_TUNNEL_CANARY_OWNER}.json"
pnpm test:aws --aws-scenario=tunnel-public-endpoint
```

## Tunnel WebSockets canary

`test:real-aws-tunnel-websockets-canary` (scenario `tunnel-websockets`) runs `stacktape tunnel --websockets` from source
without a Stacktape account in a dev network of its own (`STACKTAPE_DEV_NETWORK_SUFFIX`), so it never touches a network
that other tests or developers use. It measures the first-time setup (dev network, tunnel gateway, distribution), the
connect time of later runs with the box running and with the box stopped, HTTP latency (p50, p95) through CloudFront, a
WebSocket's round trip (p50, p95), and 50 MB down and up. It checks that the app sees `Host: localhost:<port>` and the
`X-Forwarded-*` headers, that a WebSocket carries text, binary messages and the app's close code, that `--take-over`
stops the first session, that `STACKTAPE_TUNNEL_PASSWORD` protects pages, scripts and WebSocket handshakes, that Ctrl+C
gives the offline page, and that a stopped box answers the offline page within seconds and the address stays the same.
Cleanup runs `stacktape tunnel delete` and `stacktape dev network delete`, then verifies that the stacks, the
distribution, the VPC origin, the gateway parameters and key, and the box are gone. A run takes about 50 minutes, most
of it CloudFront creating and deleting the VPC origin, and costs a few cents.

```sh
export STP_AWS_TUNNEL_WS_CANARY_DEPLOY=1
export STP_AWS_TUNNEL_WS_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_TUNNEL_WS_CANARY_PROFILE='<profile>'
export STP_AWS_TUNNEL_WS_CANARY_OWNER="local-tunnel-ws-$(date -u +%s)"
export STP_AWS_TUNNEL_WS_CANARY_STATE_FILE="$(pwd)/.stacktape-tunnel-ws-canary-${STP_AWS_TUNNEL_WS_CANARY_OWNER}.json"
pnpm test:aws --aws-scenario=tunnel-websockets
```

## Dev public URL canary

`test:real-aws-dev-public-canary` (scenario `dev-public-urls`) runs `stacktape dev --public` from source without a
Stacktape account (an empty home, credentials from the profile) on `_test-stacks/dev-public`: a container web service, a
function behind an HTTP API that calls it at `$ResourceParam('api', 'url')`, and a hosting bucket whose dev server gets
that URL injected. A start without `--public` must fail and name `--public api`. `--public api` creates the dev stack,
and `--public all` adds the second endpoint; the canary reports how long that update took. A request to the public URL
must reach the container, the deployed function must reach it too, and the frontend must get the public URL. After
`dev stop` every URL answers with the offline page. A start without `--public` must keep the endpoints without a stack
update and warn about the function, and the next `--public all` start must serve the same URLs. Cleanup runs
`stacktape delete` and verifies that the functions, queues, tables, log groups, bucket and repositories are gone. It
needs Docker; a run takes about 10 minutes and costs well under a cent.

```sh
export STP_AWS_DEV_PUBLIC_CANARY_DEPLOY=1
export STP_AWS_DEV_PUBLIC_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_DEV_PUBLIC_CANARY_PROFILE='<profile>'
export STP_AWS_DEV_PUBLIC_CANARY_OWNER="local-dev-public-$(date -u +%s)"
export STP_AWS_DEV_PUBLIC_CANARY_STATE_FILE="$(pwd)/.stacktape-dev-public-canary-${STP_AWS_DEV_PUBLIC_CANARY_OWNER}.json"
flock -w 3600 /tmp/stacktape-heavy-lane.lock pnpm test:aws --aws-scenario=dev-public-urls
```

With WebSockets, `test:real-aws-dev-public-websockets-canary` (scenario `dev-public-websockets`) runs
`stacktape dev --public api,web --websockets` on the same project in a dev network of its own
(`STACKTAPE_DEV_NETWORK_SUFFIX`), so it never touches a network other tests or developers use. It reports the first
start (dev network, VPC origin and two distributions), later starts with the box running and stopped, HTTP latency
through the address next to the local one, and the round trip of a WebSocket message. A WebSocket must reach the
container both ways, the deployed function must reach it at its address, and the frontend's hot reload socket must
connect. A crashed dev server must give the "not running" page. Starts with and without the flag, and after the canary
stops the box, must keep the addresses without a stack update. A second session must be refused, and `--take-over` must
stop the first. Without the password a WebSocket handshake gets 401. While another session serves `api`, a start from a
second copy of the project with `--public api --websockets false` must fail with `DEV_PUBLIC_URL_IN_USE` and leave the
endpoint as it is. `--websockets false` must fail with `CONFIRMATION_REQUIRED` without `--yes` and give `api` a function
URL with it; `--websockets` then gives it a new distribution. Cleanup deletes the stage, then the dev network, and
verifies the distributions, the VPC origin, the box and the gateway parameters are gone. It needs Docker; a run takes
about 50 minutes and costs a few cents.

```sh
export STP_AWS_DEV_PUBLIC_WS_CANARY_DEPLOY=1
export STP_AWS_DEV_PUBLIC_WS_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_DEV_PUBLIC_WS_CANARY_PROFILE='<profile>'
export STP_AWS_DEV_PUBLIC_WS_CANARY_OWNER="local-dev-public-ws-$(date -u +%s)"
export STP_AWS_DEV_PUBLIC_WS_CANARY_STATE_FILE="$(pwd)/.stacktape-dev-public-ws-canary-${STP_AWS_DEV_PUBLIC_WS_CANARY_OWNER}.json"
flock -w 3600 /tmp/stacktape-heavy-lane.lock pnpm test:aws --aws-scenario=dev-public-websockets
```

## Durable workflow CLI canary

`test:real-aws-durable-cli-canary` deploys `_test-stacks/durable-workflow-cli` on local AWS credentials, without the
Console: a durable workflow and a function connected to it. It drives runs with the `workflow` commands in agent mode:
start with an ID twice (one run), two starts of one ID at the same moment (one `started`, one `existing`), a different
payload under that ID (refused), list, show, approve and reject a callback, stop a run during its wait, rerun a failed
run and every failed run since the start, and `start --wait`. The connected function starts and approves runs through
`@stacktape/workflows` from source. Before the deploy it checks that the deployment bucket and image repository do not
exist yet. Cleanup stops the workflow's open runs (the function is found by its logical ID in the owned stack), deletes
the stack, and verifies the stack, functions and roles are gone; the log groups are deleted, and the bucket and
repository are deleted only when they carry the run's owner tag. A recovery run (`-- --cleanup-only`) needs the region
the state file names, and fills in names that state files from earlier canary versions lack. A run takes about 10
minutes. The project name starts with `stp-dw-cli-`.

```sh
export STP_AWS_DURABLE_CLI_CANARY_DEPLOY=1
export STP_AWS_DURABLE_CLI_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_DURABLE_CLI_CANARY_PROFILE='<profile>'
export STP_AWS_DURABLE_CLI_CANARY_OWNER="local-durable-$(date -u +%s)"
export STP_AWS_DURABLE_CLI_CANARY_STATE_FILE="$(pwd)/.stacktape-durable-cli-canary-${STP_AWS_DURABLE_CLI_CANARY_OWNER}.json"
pnpm --filter @stacktape/cli run test:real-aws-durable-cli-canary
```

## Stage features canary

`test:real-aws-stage-features-canary` checks the foundation of the features that act inside a stack (sleep, database
auto-resize, spend protection) with the `example` feature, which only this test turns on. It copies
`_test-stacks/stage-features` (one function) and deploys three throwaway stacks of one project on local AWS credentials,
without the Console. The script calls them `aa`, `bb` and `cc`:

- `aa` (stage `qq-zz`) has the feature.
- `bb` (stage `qq`) has the feature and is told to change `aa`'s function. Its stack name is the start of `aa`'s stack
  name, so a role that named resources by a pattern would reach across.
- `cc` never has the feature.

It asserts that:

- the example workflow, its `stp-live` alias, the stage check, its rule and the stack info marker exist; the settings
  record, the state record and its copy are in the deployment bucket; and the state record names the deployed release;
- the stage check's role may invoke the workflow's alias, and neither the stack's service function nor a user's function
  (IAM policy simulation);
- a write of the stack's lock without the marker of newer Stacktape versions is refused by the bucket, and one with the
  marker is not;
- the scheduled rule runs the check, which starts a run, which makes its three calls on the stack's own function;
- `workflow start|stop|resume|rerun|approve|reject` refuse the internal workflow, and `workflow runs` lists its runs;
- with the stack's lease held from outside, a run backs off without changing anything, and a run waits when the lease is
  given back in time;
- `bb`'s run is refused by AWS on `aa`'s function for each of its three calls, one per kind of role statement (an ARN
  attribute, an ARN written out, a tag condition), and the check records the failure once;
- a rollback goes back to the settings of the release it restores, and the state record names that release;
- a full deploy with a run in progress needs no confirmation and leaves the run alone;
- after a run was stopped while it held the lease, the next deploy waits for the lease, clears what the run left and
  goes through as a fast deploy;
- a deploy that turns the feature off, with runs in progress and no `--yes`, removes the workflow, ends its runs, undoes
  the feature, and lets older Stacktape versions write the lock again;
- a stack without the feature has nothing of it, and a delete with a run in progress leaves nothing behind.

With `STP_AWS_STAGE_FEATURES_CANARY_MAIN_CHECKOUT` set to the root of a checkout of a version from before these features
(installed, with `build:dev-artifacts` run), it also runs that version's `deploy` against `bb` and asserts that it fails
with "access denied" and leaves the stack untouched, and it compiles the feature-off template with both CLIs and
compares them byte for byte. With `STP_AWS_STAGE_FEATURES_CANARY_CLI_BINARY` set to a release binary that has its
`helper-lambdas` folder beside it, that installed CLI turns the feature on for `cc`, the run of the shipped artifact
makes its change, and the installed CLI turns the feature off again. Cleanup stops open runs, deletes the three stacks,
and verifies with AWS that the functions, roles, log groups, deployment buckets and image repositories are gone. Lambda
deletes a durable function asynchronously, so that check waits up to ten minutes. A run takes about 30 minutes and a few
cents. The project name starts with `stp-sf-`.

```sh
export STP_AWS_STAGE_FEATURES_CANARY_DEPLOY=1
export STP_AWS_STAGE_FEATURES_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_STAGE_FEATURES_CANARY_PROFILE='<profile>'
export STP_AWS_STAGE_FEATURES_CANARY_OWNER="local-stage-features-$(date -u +%s)"
export STP_AWS_STAGE_FEATURES_CANARY_STATE_FILE="$(pwd)/.stacktape-stage-features-canary-${STP_AWS_STAGE_FEATURES_CANARY_OWNER}.json"
pnpm --filter @stacktape/cli run test:real-aws-stage-features-canary
```

## Cost command canary

`test:real-aws-cost-canary` deploys `_test-stacks/cost-command` on local AWS credentials, without the Console: one web
service sized 1 vCPU and 2 GB for a static page, behind an HTTP API (a load balancer without a custom domain needs the
Console), reaching the internet every 20 seconds through the stage's own NAT gateways. The stage is called `canary`, a
name that says nothing about production, so only `stackConfig.stageType: non-production` makes it non-production; the
scan must read that from the deployed config. The service has an environment value unique to the run, which must never
appear in the scan's output.

After 240 requests to the service's HTTP API, it waits until CloudWatch has that hour and a few minutes of the quiet
hour after it (the sleep rule compares busy and quiet hours), then runs `stacktape cost --agent` and checks: the stage
type and where it came from, a plausible eu-west-1 estimate, the Spot finding with its edit and warnings and no guessed
saving, the arm64 investigation, the metric-read cost and the price date, and that the rules that need a week of history
said nothing. Then it repeats the scan in-process with the history minimum lowered to zero and a window that ends after
the current hour: the oversized service, the NAT gateways and the always-on stage must produce their findings with
plausible savings, and the total with all of them applied together must be smaller than their savings added up. Cleanup
deletes the stack with `stacktape delete` and verifies the stack, the deployment bucket and the NAT gateways are gone. A
run takes 40 to 80 minutes, most of it waiting for the next hour, and costs about $0.30. The project name starts with
`v4costcanary-`.

```sh
export STP_AWS_COST_CANARY_DEPLOY=1
export STP_AWS_COST_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_COST_CANARY_PROFILE='<profile>'
export STP_AWS_COST_CANARY_OWNER="local-cost-$(date -u +%s)"
export STP_AWS_COST_CANARY_STATE_FILE="$(pwd)/.stacktape-cost-canary-${STP_AWS_COST_CANARY_OWNER}.json"
pnpm --filter @stacktape/cli run test:real-aws-cost-canary
```

## Database auto-resize canary

`test:real-aws-database-auto-resize-canary` proves `autoResize` end to end with two disposable stacks, deployed through
the source CLI without a Stacktape account, on stage `main` (which counts as production): A, one RDS PostgreSQL database
on `db.t4g.medium` with `autoResize: { smallest: db.t4g.small, largest: db.t4g.medium }`, and B, whose stack name starts
with A's and whose settings a test-only variable (`STP_INTERNAL_AUTO_RESIZE_TEST_FOREIGN_DATABASE`) points at A's
database. A second test-only variable (`STP_INTERNAL_AUTO_RESIZE_TEST_TIMING`) makes the check look every 5 minutes at
the last hour of 1-minute metrics and makes a proposal due 8 minutes after it is made. The canary ticks the stage checks
itself as their schedule does. It:

1. starts B's workflow on A's database as B's check would: AWS must refuse B's role and A must stay as it is; an IAM
   simulation shows each changing action refused for B's role on A's database, and A's own role denied deleting it;
2. waits for A's proposal to move to `db.t4g.small` and its approval run, checks that nothing moves at the due time
   without an approval, then approves with `stacktape database approve`;
3. waits for the move while `database-write-probe.ts` writes a row every 200 ms: no acknowledged write lost, the move in
   the history, the previous instance kept for the watch, `ResizeEvents` in CloudWatch;
4. deploys A again with another backup retention, so CloudFormation updates the database: it stays on `db.t4g.small`,
   and the template keeps `db.t4g.medium`, so neither the deploy nor its rollback has a size to change;
5. loads A's CPU until the watch moves it back to `db.t4g.medium`, covered by the first approval;
6. deletes both stacks with the resize canary's verified cleanup: no stack, instance, snapshot, retained backup,
   Blue/Green deployment, group, bucket or repository of the run is left.

A run takes about 2½ hours and costs well under a dollar. Logs and the probe's records are in `<state file>.d/`.

```sh
export STP_AWS_AUTORESIZE_CANARY_DEPLOY=1
export STP_AWS_AUTORESIZE_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_AUTORESIZE_CANARY_PROFILE='<profile>'
export STP_AWS_AUTORESIZE_CANARY_OWNER="local-autoresize-$(date -u +%s)"
export STP_AWS_AUTORESIZE_CANARY_STATE_FILE="$(pwd)/.stacktape-autoresize-canary-${STP_AWS_AUTORESIZE_CANARY_OWNER}.json"
export STP_AWS_AUTORESIZE_CANARY_REPORT="$(pwd)/.stacktape-autoresize-canary-${STP_AWS_AUTORESIZE_CANARY_OWNER}.report.json"
pnpm --filter @stacktape/cli run test:real-aws-database-auto-resize-canary
```

After an interruption, the printed cleanup command (`--cleanup-only`) deletes and verifies what the state file names.

## RDS template size probe

`rds-template-class-probe.ts` checks the fact `autoResize` relies on: CloudFormation changes no instance size when the
template's size does not change, even though the instance runs on another size. It creates one db.t4g.micro PostgreSQL
instance (single-AZ) in a plain CloudFormation stack, resizes it to db.t4g.small outside CloudFormation, and updates the
stack three times with the template still naming db.t4g.micro: once without touching the database, once with another
backup retention, and once with a change that fails on a later resource and rolls back. After each, the instance must
run on db.t4g.small and RDS must show no size change. The stack is deleted in `finally`, without a final snapshot or
kept backups, and the deletion is checked. It takes about 45 minutes.

```sh
STP_AWS_RDS_CLASS_PROBE_DEPLOY=1 STP_AWS_RDS_CLASS_PROBE_EXPECTED_ACCOUNT_ID='<12-digit account id>' \
STP_AWS_RDS_CLASS_PROBE_PROFILE='<profile>' STP_AWS_RDS_CLASS_PROBE_OWNER="local-rds-probe-$(date -u +%s)" \
STP_AWS_RDS_CLASS_PROBE_STATE_FILE="$(pwd)/.stacktape-rds-class-probe.json" \
bun scripts/real-aws/rds-template-class-probe.ts
```

## Aurora resize probe

`aurora-resize-probe.ts` measures how a provisioned Aurora cluster behaves when its instances change size, without the
CLI. One plain CloudFormation stack per run: a cluster with a writer and a reader on `db.t4g.medium`, in its own VPC and
reachable only from this machine. A probe writes a row every 200 ms through the cluster endpoint while the reader
changes size in place, the cluster fails over to it, the previous writer changes size as a reader, and the writer
changes size in place. The report gives the longest write pause and the writers seen in each step. Then, with one
instance on `db.t4g.large` and the template still naming `db.t4g.medium`, four stack updates (nothing of the database,
the cluster's backup retention, a property of both instances, and a change that rolls back) must leave every size as it
was. The report also holds `max_connections` and the lowest free memory CloudWatch reported, idle, on each size. The
stack is deleted in `finally`, and the deletion is checked. `STP_AWS_AURORA_PROBE_ENGINE` is `postgres` or `mysql`. It
takes about 1½ hours.

`STP_AWS_AURORA_PROBE_MODE=cache` measures free memory with a full cache instead of resizing: idle for 5 minutes, then
with about 5 GB of data written to the writer (more than its 4 GB of memory) and read again and again for 10 minutes.
The report's `cache` holds the free memory of both, the cache setting and the table's size. It takes about 45 minutes.

```sh
STP_AWS_AURORA_PROBE_DEPLOY=1 STP_AWS_AURORA_PROBE_EXPECTED_ACCOUNT_ID='<12-digit account id>' \
STP_AWS_AURORA_PROBE_PROFILE='<profile>' STP_AWS_AURORA_PROBE_OWNER="local-aurora-probe-$(date -u +%s)" \
STP_AWS_AURORA_PROBE_ENGINE=postgres STP_AWS_AURORA_PROBE_STATE_FILE="$(pwd)/.stacktape-aurora-probe.json" \
bun scripts/real-aws/aurora-resize-probe.ts
```

## Stage sleep canary

`test:real-aws-stage-sleep-canary` checks stage sleep (`stackConfig.sleep`) on two throwaway stacks of one project, on
local AWS credentials and without the Console. The script writes both configs itself: the services run a public
`busybox` image, so nothing is built.

- Stage `rd`: a web service in private subnets behind an HTTP API, an RDS PostgreSQL instance (`db.t4g.micro`), a NAT
  instance, a bastion and an SQS queue the service reads, which keeps messages for an hour.
- Stage `rda`: a web service behind an HTTP API with scaling, a bastion, and an Aurora Serverless v2 database.

The first stack's name is the start of the second's on purpose: a role that reached resources by a name pattern would
reach the other stack. Neither stack has a load balancer: one needs a domain of its own or the Console, and the scenario
runs without the Console. Waiting for a load balancer's targets to be healthy is covered by unit tests only.

It asserts that:

- with awake hours that ended, two checks at the same moment start one sleep run;
- a sleep run stopped half-way is finished by a second run that the next check starts: no tasks, scaling suspended, the
  database stopped, the NAT instance and the bastion gone, and a list of what keeps billing;
- the Aurora Serverless v2 database pauses by itself (capacity 0);
- each stack's workflow, told to change the other stack's service, scaling target, database and instance group, is
  refused by AWS on every call, and the other stack is unchanged;
- `stage status` names the state, the reason, what keeps billing and the next wake-up;
- with `STP_AWS_STAGE_SLEEP_CANARY_OLD_CLI_VERSION` set (for example `4.0.1`), that released CLI refuses a config with
  `sleep`, and with a config without it is refused by the stack's bucket before it changes anything;
- `stage wake` brings back the task count, the scaling flags, the instance groups and the database, and the URL answers;
- a deploy of a sleeping stage wakes it first and leaves a two-hour hold, so the next check does not put it back to
  sleep;
- after the minimum capacity is raised to 0.5, a sleep stops the Aurora cluster, and `stacktape delete` of that sleeping
  stage starts the cluster and then deletes the stack;
- a queue message that grows older than the wake margin wakes `rd` outside its awake hours;
- with awake hours that start 40 minutes later and a sleep by hand, the scheduled check alone starts the wake the last
  wake plus 6 minutes before `from`, and the stage is up by `from`;
- `stacktape delete` of the sleeping RDS stage works without starting the database;
- the `AsleepSeconds` and `WakeSeconds` metrics exist, and nothing is left: stacks, databases, automated backups,
  functions, roles, buckets.

Cleanup starts a stopped Aurora cluster before it falls back to a direct stack delete. A run takes about 3 hours 15
minutes, most of it waiting for databases, and costs well under a dollar. The project name starts with `stp-sl-`.

```sh
export STP_AWS_STAGE_SLEEP_CANARY_DEPLOY=1
export STP_AWS_STAGE_SLEEP_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_STAGE_SLEEP_CANARY_PROFILE='<profile>'
export STP_AWS_STAGE_SLEEP_CANARY_OWNER="local-stage-sleep-$(date -u +%s)"
export STP_AWS_STAGE_SLEEP_CANARY_STATE_FILE="$(pwd)/.stacktape-stage-sleep-canary-${STP_AWS_STAGE_SLEEP_CANARY_OWNER}.json"
export STP_AWS_STAGE_SLEEP_CANARY_OLD_CLI_VERSION=4.0.1 # optional
pnpm --filter @stacktape/cli run test:real-aws-stage-sleep-canary
```

## Preview defaults canary

`test:real-aws-preview-defaults-canary` checks what a preview deploy (`deploy --preview`) adds when the config does not
say otherwise: sleep when unused and Spot. One throwaway stack, stage `pr-1`, on local AWS credentials and without the
Console: a web service behind an HTTP API that runs a public `node` image, so nothing is built. The config says nothing
about sleep, Spot or the stage type.

It asserts that:

- the first `deploy --preview` says in one line that the stage sleeps after 30 minutes without use and runs `web` on
  Spot; the settings record has `whenIdle` 30, the service's only capacity provider is `FARGATE_SPOT`, its running tasks
  are on Spot, and the stored configuration has both defaults;
- a second `deploy --preview` with `sleep.whenIdle.afterMinutes: 10` keeps the config's sleep, keeps Spot, and holds the
  stage awake for 30 minutes (the `afterMinutes` of the release it replaces) instead of 2 hours;
- left alone, the stage falls asleep by itself, its service wants no tasks, and the `AsleepSeconds` metric records the
  time asleep;
- a visit gets the waking page, then the application, again on Spot;
- `stacktape delete` leaves nothing: stack, functions, roles, bucket.

The report's `receiptInputs` are what the Console's receipt needs (the stored configuration, the settings record, the
stack's life and the hours asleep). `apps/console/api/scripts/preview-receipt-from-canary.ts` states the receipt from
them. A run takes about 50 minutes and costs a few cents. The project name starts with `stp-pd-`. It is a durable
canary: run one at a time in the account.

```sh
export STP_AWS_PREVIEW_DEFAULTS_CANARY_DEPLOY=1
export STP_AWS_PREVIEW_DEFAULTS_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_PREVIEW_DEFAULTS_CANARY_PROFILE='<profile>'
export STP_AWS_PREVIEW_DEFAULTS_CANARY_OWNER="local-preview-defaults-$(date -u +%s)"
export STP_AWS_PREVIEW_DEFAULTS_CANARY_STATE_FILE="$(pwd)/.stacktape-preview-defaults-canary-${STP_AWS_PREVIEW_DEFAULTS_CANARY_OWNER}.json"
export STP_AWS_PREVIEW_DEFAULTS_CANARY_REPORT="$(pwd)/.stacktape-preview-defaults-canary-${STP_AWS_PREVIEW_DEFAULTS_CANARY_OWNER}-report.json"
pnpm --filter @stacktape/cli run test:real-aws-preview-defaults-canary
```

## Spend protection canary

`test:real-aws-spend-protection-canary` deploys `_test-stacks/spend-protection` as two throwaway stages of one project,
on local AWS credentials and without the Console, both marked non-production: `aa` (`stacktape.yml`, a worker whose only
trigger is a queue, stops shortened to 10 minutes by a test-only setting) and `bb` (`stacktape-bb.yml`, the same worker
with an HTTP route as well, a second such worker, and lever 3 of `report` aimed at `aa`'s function by a test-only
setting). It writes a normal with 48 hours of history into each state record, sends every queue independent messages,
and asserts that:

- the check alerts on every worker; `aa`'s trigger is disabled without a person, with messages waiting and a one-time
  EventBridge Scheduler entry that ends the stop; `bb`'s workers get proposals that wait for a person;
- runs started by hand with `approve`, `release`, a copied generation or a forged target are refused and change nothing;
- with `aa`'s stage check rule disabled and its run stopped, the end schedule alone turns the trigger back on at the
  stop's end and deletes itself;
- `spend approve` and `spend undo` answer the run's callbacks: concurrency 0, then exactly what was there;
- a redeploy of `bb` voids the other proposal and stops its run, and an approval sent afterwards with the callback ID
  from before the deploy changes nothing;
- `bb`'s role is refused by AWS on `aa`'s function, and IAM simulation shows each role reaches only its own stack.

It also records how late each meter's CloudWatch data arrives and what the check costs. Cleanup stops open runs,
re-enables a disabled check rule, deletes both stacks and verifies that functions, roles, log groups and deployment
buckets are gone. A run takes about an hour and a few cents. The project name starts with `stp-sp-`. Run only one
durable-function canary at a time.

```sh
export STP_AWS_SPEND_PROTECTION_CANARY_DEPLOY=1
export STP_AWS_SPEND_PROTECTION_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_SPEND_PROTECTION_CANARY_PROFILE='<profile>'
export STP_AWS_SPEND_PROTECTION_CANARY_OWNER="local-spend-$(date -u +%s)"
export STP_AWS_SPEND_PROTECTION_CANARY_STATE_FILE="$(pwd)/.stacktape-spend-canary-${STP_AWS_SPEND_PROTECTION_CANARY_OWNER}.json"
pnpm --filter @stacktape/cli run test:real-aws-spend-protection-canary
```

`test:real-aws-scalable-target-tag-canary` proves that `application-autoscaling:RegisterScalableTarget` honours the
stack's tag condition (lever 2 of spend protection): allowed on a scalable target with the stack's tag, refused on one
tagged with a name that starts with it.

## v3 upgrade canary

`test:real-aws-v3-upgrade` (scenario `v3-upgrade-customer-shapes`) proves that stacks created by the released 3.x CLIs
the customers run upgrade to the current CLI as the
[upgrade guide](../../../docs/content/getting-started/upgrading-from-v3.mdx) says. It runs two fixtures from
`_test-stacks/v3-upgrade` in parallel, shaped like the paying customers' stacks: `agency` (YAML, eu-central-1: a PHP
container on EC2 behind a CDN with a firewall and an edge function, MySQL, a Nixpacks site, DynamoDB, a function with an
alarm, an afterDeploy migration) and `saas` (TypeScript with the `stacktape` npm package, us-east-1: a container
workload behind a load balancer, a CDN-routed single-page app, functions with webhook alarms, a raw-CloudFormation
Aurora cluster, an afterDeploy migration).

For each fixture it installs the customer's 3.x CLI (the 3.7.1 release binary for `agency`, the `stacktape@3.5.7` npm
package for `saas`) and deploys twice against the dev Stacktape API, which runs the v4 Console, the second time a
code-only change (`--hotSwap` for `agency`). `STP_AWS_V3_UPGRADE_SAAS_V3_VERSION=3.7.1` starts `saas` from 3.7.1
instead. 3.7.1 runs in agent mode; 3.5.7 has no agent result record, so it runs as a CI script and its exit code
decides. 3.5.7 has no webhook alarm channel, so a 3.5.7 run gives the `saas` alarms an MS Teams channel pointed at the
same sink, in both configs. It then applies the documented migration (`stacktape.v3.*` → `stacktape.yml`/`.ts`, and for
`saas` the package built from this checkout), deploys with the source CLI using the customers' v3 command lines, and
fails if a stateful resource was replaced or deleted, a site stopped serving, a database row an earlier deploy wrote is
missing, or a function, the batch job or the alarm webhook stopped working. A code-only change must then take the fast
path. Deletion is verified for the stacks, the secrets, the final Aurora snapshots and the Console projects; edge
function replicas that AWS has not released are left for `--cleanup-only`. The batch jobs exist only in the migrated
`saas` config: AWS Batch no longer creates the Amazon Linux 2 compute environments 3.x asks for. A run takes about 70
minutes, needs Docker and costs a few dollars (RDS, Aurora, an EC2 instance, two load balancers, CloudFront).

```sh
export STP_AWS_V3_UPGRADE_DEPLOY=1
export STP_AWS_V3_UPGRADE_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_V3_UPGRADE_PROFILE='<profile>'
export STP_AWS_V3_UPGRADE_OWNER="u$(date -u +%m%d%H%M)"
export STP_AWS_V3_UPGRADE_STATE_FILE="$HOME/.stacktape-v3-upgrade-${STP_AWS_V3_UPGRADE_OWNER}.json"
export STP_AWS_V3_UPGRADE_REPORT="$HOME/.stacktape-v3-upgrade-${STP_AWS_V3_UPGRADE_OWNER}.report.json"
pnpm test:aws --aws-scenario=v3-upgrade-customer-shapes
```

The runner keeps its working copies under a `v3-upgrade-<owner>` folder next to the state file. Keep the state file
until `--cleanup-only` has deleted the deferred edge functions.

These canaries share their guardrails through `source-cli-canary.ts`. Each prints one exact `--cleanup-only` command
when cleanup does not finish.

## Observability fixture (not yet qualified)

`_test-stacks/observability-smoke` is a candidate fixture, not a verified end-to-end runner. Its
[acceptance checklist](../../_test-stacks/observability-smoke/README.md) describes the signal, Console, and cleanup
boundaries that still need a real AWS qualification run. There is no `observability-signal-path` automated scenario. Do
not count a deployment, a matching span substring, or stack deletion alone as that proof.

## Init canary

This drives the browser-facing `stacktape init` API, writes and validates the generated config, deploys it, resolves the
composed resource URL, checks the live response, and removes the exact resources recorded for the run.

The wizard runs signed in the way `stacktape login` or the wizard's own sign-in leaves a machine: the API key is
persisted in a fresh HOME, and the wizard's environment has no `STACKTAPE_API_KEY`. Its target check, deploy and URL
lookup children must therefore find the credentials there. Before deploying, the canary edits the reviewed config and
requires the wizard to refuse the next create and check the target again.

```sh
export STACKTAPE_API_KEY='<development API key>'
export STP_AWS_CANARY_DEPLOY=1
export STP_AWS_CANARY_CONFIRM_DISPOSABLE=this-is-a-disposable-test-account
export STP_AWS_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
export STP_AWS_CANARY_CREDENTIAL_MODE=profile
export STP_AWS_CANARY_PROFILE='<profile>'
export STP_INIT_CANARY_AWS_ACCOUNT='<connected disposable account name>'
export STP_AWS_CANARY_PROJECT_NAME="v4canary-init-$(date -u +%s)"
export STP_AWS_CANARY_OWNER="local-init-$(date -u +%s)"
export STP_AWS_CANARY_STATE_FILE="$(pwd)/.stacktape-init-canary-${STP_AWS_CANARY_PROJECT_NAME}.json"
export STP_INIT_CANARY_FIXTURE=express-basic
export STP_INIT_CANARY_CODING_AGENT=none
pnpm --filter @stacktape/cli run test:real-aws-init-canary
```

Fixtures are `express-basic`, `express-postgres-migration`, `vite-static`, and `fastapi-basic`. Set the coding agent to
`claude-code` or `codex` only when that mode is the subject of the test.

To test an immutable preview, set `STP_AWS_CANARY_CLI_PATH` to its absolute executable and
`STP_AWS_CANARY_EXPECTED_CLI_VERSION` to the exact version. The init process and deploy child then use the same binary.

If the run stops before cleanup, restore the same account, project, owner, fixture and state-file variables, then run:

```sh
pnpm --filter @stacktape/cli run test:real-aws-init-canary -- --cleanup-only
```

Cleanup verifies the recorded account, stack identity, owner and creation time before deleting anything. Investigate a
refusal; do not edit the state file to bypass it.

## AppSync endpoint canary

This synthesizes the authored Lambda/AppSync family through configuration validation, resource resolution and template
finalization, then deploys the resulting family with CloudFormation. The Lambda uses a small inline handler so the
assertion covers endpoint delivery and the generated service role. An unsigned request must receive 401; a signed
request with a variable must return the exact resolver result. Cleanup checks the recorded stack, API, Lambda, roles and
log groups, including exact owned log groups recreated by late service log delivery.

The profile is fixed to `stacktape-e2e` and the region to `eu-west-1`. Verify its account with STS before supplying the
expected ID. Choose a unique project, owner and absolute state path; keep that state for recovery.

```sh
export STP_ENDPOINT_CANARY_DEPLOY=1
export STP_ENDPOINT_CANARY_CONFIRM_DISPOSABLE=this-is-a-disposable-test-account
export STP_ENDPOINT_CANARY_EXPECTED_ACCOUNT_ID='<verified 12-digit account id>'
export STP_ENDPOINT_CANARY_PROJECT="v4endpoint-$(date -u +%s)"
export STP_ENDPOINT_CANARY_OWNER="local-endpoint-$(date -u +%s)"
export STP_ENDPOINT_CANARY_STATE_FILE="$(pwd)/.stacktape/endpoint-${STP_ENDPOINT_CANARY_PROJECT}.json"
mkdir -p .stacktape
pnpm --filter @stacktape/cli run test:real-aws-endpoint
```

If interrupted, use the same variables and run
`pnpm --filter @stacktape/cli run test:real-aws-endpoint -- --cleanup-only`. A refused account or existing-name
preflight grants no cleanup authority. A recovery state mismatch stops deletion.

## Deployed Lambda development canary

`test:real-aws-lambda-dev` runs the real `stacktape dev` (source CLI, API key from `apps/cli/.env.local`) against the
disposable `stacktape-e2e` account with an isolated dev network (`STACKTAPE_DEV_NETWORK_SUFFIX`). The first
`dev --agent` creates the dev network and the dev stack while a second stage of the new project starts at the same
moment (cold: both create the Console project, one creates the network). Near the end both stages start together again
on the running box (warm). Each time both sessions must become ready and a function of each stage must reach that
stage's own local database. Deployed arm64 and x86_64 functions must read an initial and an edited row of local
PostgreSQL through the dev box and ping local Redis; a VPC function must read the database and leave for the internet
through the box's public IP. A killed SSM plugin must recover on its own, a second stage must run at the same time on
its own SSM session, and `dev network` must name the session that runs each of the two stages. A copy of the project in
another directory stands for the same developer's second machine: its `dev --agent` of the running stage must be refused
before it deploys anything, `dev network delete` must be refused while the session runs, and `--takeOver` must move the
stage once (the relay's log on the box, read through SSM Run Command, must show one take-over per relayed database and
one of the first session's presence). A warm function's pooled connection to the first machine must be closed by the
take-over, and the first session must stop itself and record a reason that names the second. `dev network` must show the
stopped box, and the next `dev --agent` must start the stopped box. A last session has its box stopped as soon as its
SSM session opens; it must start the box again and its tunnels must open. Cleanup stops only this run's agents, by
project directory and stage, never by port alone, then deletes the three stages and the network with the CLI and then
verifies with AWS that the stacks, box, its interfaces, leases, functions, log groups, SSM sessions and local containers
are gone. The run writes its timings (first start, wake, query latency, reconnect, recovery from a stop during startup,
deletion) to `STP_AWS_LAMBDA_DEV_REPORT`. It needs Linux and Docker and creates a Console project record named
`v4lambdadev-<id>`, which the CLI cannot delete.

```sh
export STP_AWS_LAMBDA_DEV_DEPLOY=1
export STP_AWS_LAMBDA_DEV_CONFIRM_DISPOSABLE=this-is-a-disposable-test-account
export STP_AWS_LAMBDA_DEV_PROFILE=stacktape-e2e
export STP_AWS_LAMBDA_DEV_EXPECTED_ACCOUNT_ID='<exact disposable account id>'
export STP_AWS_LAMBDA_DEV_OWNER='<unique lowercase run id>'
export STP_AWS_LAMBDA_DEV_STATE_FILE='<absolute fresh state file>'
export STP_AWS_LAMBDA_DEV_REPORT='<absolute report file>'
# Optional: the AWS region (default eu-west-1), so concurrent runs of different tasks do not share one.
export STP_AWS_LAMBDA_DEV_REGION=eu-west-1
# Optional: the dev network suffix (default: the run's id); the run refuses a name that is taken.
export STP_AWS_LAMBDA_DEV_NETWORK_SUFFIX='<lowercase letters or digits>'
pnpm --filter @stacktape/cli run test:real-aws-lambda-dev
```

An interrupted run prints its exact recovery command. Keep the same variables and run
`pnpm --filter @stacktape/cli run test:real-aws-lambda-dev -- --cleanup-only` before starting another run. This is an
explicit release lane; normal test commands cannot opt into it.

## Stream first-event canary

`test:real-aws-stream-first-event` checks whether a DynamoDB stream record written right after a start reaches its
function. Its project has one table with a stream and two functions on it: `fromLatest` (`startingPosition: LATEST`) and
`fromTrimHorizon` (`TRIM_HORIZON`). After each start, the run writes a probe item every 10 seconds until the LATEST
function has received one, then waits for the rest and reads both functions' log groups. It does this after a fresh
`dev --agent` (which creates the dev stack), a warm `dev --agent` of the same unchanged stage, and a plain `deploy` of a
second stage, `RUNS` times each.

The run fails if the TRIM_HORIZON function misses a probe after any start, or if either function misses one after a warm
start. It also fails if a fresh start's status does not say that both new mappings read late (with the LATEST warning
for `fromLatest` only), or if a warm start's status mentions new mappings. LATEST losses after a fresh start are
recorded rather than asserted: AWS documents that a new mapping can take several minutes to start polling and that
LATEST skips what is written meanwhile. The report lists, per start, how many probes each function received, how many
seconds after the start the first probe it received was written, and the mappings' state. The fixture uses no local
resource, so no dev network is created. Cleanup deletes both stages with the CLI and verifies that the stacks, functions
and log groups are gone.

```sh
export STP_AWS_STREAM_EVENT_DEPLOY=1
export STP_AWS_STREAM_EVENT_CONFIRM_DISPOSABLE=this-is-a-disposable-test-account
export STP_AWS_STREAM_EVENT_PROFILE=stacktape-e2e
export STP_AWS_STREAM_EVENT_EXPECTED_ACCOUNT_ID='<exact disposable account id>'
export STP_AWS_STREAM_EVENT_OWNER='<1-12 lowercase letters or digits, unique per run>'
export STP_AWS_STREAM_EVENT_STATE_FILE='<absolute fresh state file>'
export STP_AWS_STREAM_EVENT_REPORT='<absolute report file>'
# Optional: region (default eu-west-1), dev network suffix (default: the owner), starts per scenario (default 2).
export STP_AWS_STREAM_EVENT_REGION=eu-west-1
export STP_AWS_STREAM_EVENT_RUNS=2
pnpm --filter @stacktape/cli run test:real-aws-stream-first-event
```

An interrupted run keeps its state file. Rerun with the same variables and `-- --cleanup-only` before another run.
