import { z } from 'zod';
import { SUPPORTED_AWS_REGIONS } from '@stacktape/config/aws-regions';

// ============ Base Option Schemas ============

export const awsRegion = z.enum(SUPPORTED_AWS_REGIONS).describe(`#### AWS Region
---
The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html).

For commands such as \`deploy\`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, \`AWS_DEFAULT_REGION\`, the default saved with \`defaults set\`, then the AWS profile.`);

export const logLevel = z.enum(['info', 'debug', 'error']).describe(`#### Log Level
---
The level of logs to print to the console.
- \`info\`: Basic information about the operation.
- \`error\`: Only errors.
- \`debug\`: Detailed information for debugging.`);

export const quiet = z.boolean().describe(`#### Quiet
---
Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed.`);

export const stage = z.string().describe(`#### Stage
---
The stage for the operation (e.g., \`production\`, \`staging\`, \`dev-john\`). You can set a default stage using the \`defaults set\` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash.`);

export const configPath = z.string().describe(`#### Config File Path
---
The path to your Stacktape configuration file, relative to the current working directory.
Without it, Stacktape uses the one \`stacktape.ts\`, \`stacktape.yml\`, \`stacktape.yaml\` or \`stacktape.js\` in the working directory. When there are several, the command stops and asks you to choose one with this option.`);

const profile = z.string().describe(`#### AWS Profile
---
The AWS profile to use for the command. You can manage profiles using the \`aws-profile:*\` commands and set a default profile with \`defaults set\`.

For commands that use a connected AWS account, \`--profile\` (or \`AWS_PROFILE\`) selects the connected account the profile belongs to, unless \`--aws-account\` is set. The command fails if that account is not connected.`);

const help = z.string().describe(`#### Show Help
---
If provided, the command will not execute and will instead print help information.`);

export const awsAccount = z.string().describe(`#### AWS Account
---
The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts).

Without it, the account is chosen by \`--profile\`, \`AWS_PROFILE\` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. \`--aws-account\` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account.`);

export const projectName = z.string().describe(`#### Project Name
---
The name of the Stacktape project for this operation.

Commands that target a stack take it from \`projectName\` in the project's config when the flag is absent.`);

export const organizationName = z.string().describe(`#### Organization Name
---
The name of the Stacktape organization.`);

export const organizationId = z.string().describe(`#### Organization ID
---
The ID of the Stacktape organization.`);

export const issueId = z.string().describe(`#### Issue ID
---
The ID of the issue to act on.`);

export const issueStatus = z.enum(['OPEN', 'RESOLVED', 'IGNORED']).describe(`#### Issue Status Filter
---
Filter tracked errors by status (OPEN, RESOLVED, IGNORED).`);

export const incidentId = z.string().describe(`#### Incident ID
---
The ID of the incident to act on.`);

export const incidentStatus = z.enum(['ACTIVE', 'OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'ALL'])
  .describe(`#### Incident Status Filter
---
Filter incidents by status. ACTIVE (the default) means OPEN + ACKNOWLEDGED.`);

export const aiProvider = z.enum(['claude', 'codex', 'grok', 'opencode']).describe(`#### AI Provider
---
The AI provider whose subscription to connect for hosted incident runs, and so the coding agent those runs use: \`claude\` (a Claude subscription for Claude Code, through \`claude setup-token\`), \`codex\` (a ChatGPT plan for Codex, from \`codex login\`), \`grok\` (a Grok sign-in, from \`grok login\`) or \`opencode\` (what OpenCode is signed in to, from \`opencode auth login\`). When omitted in a terminal, the command asks which provider to use; a non-interactive run must pass it.`);

export const codingAgents = z.array(
  z.enum(['claude-code', 'codex', 'cursor', 'vscode', 'copilot', 'windsurf', 'opencode'])
).describe(`#### Coding Agents
---
The coding agents to set up (or remove), for example \`--coding-agents claude-code,cursor\`. Without it, an interactive terminal asks with the agents found on this machine preselected; a non-interactive run uses every agent it finds.`);

export const incidentWatchTimeoutSeconds = z.number().int().min(1).max(86_400).describe(`#### Incident Watch Timeout
---
Maximum number of seconds to wait for the incident to recover. Defaults to 900 seconds.`);

export const incidentWatchStabilitySeconds = z.number().int().min(0).max(3_600)
  .describe(`#### Incident Watch Stability Window
---
Number of continuous seconds the incident must remain resolved before the command succeeds. A recurring signal resets the window. Defaults to 30 seconds.`);

export const workflowRunId = z.string().describe(`#### Run ID
---
The ID of a durable workflow run, as \`workflow start\` printed it or \`workflow runs\` lists it.`);

export const spendStopId = z.string().describe(`#### Stop ID
---
The ID of a stop by spend protection, as \`spend list\` lists it and the alert names it.`);

export const workflowStartRunId = z.string().describe(`#### Run ID
---
The ID of the new run: 1–64 letters, digits, \`-\` or \`_\`. Starting the same ID with the same payload again returns the existing run instead of starting a second one. AWS keeps the ID of a finished run until its history retention ends. Without it, a random ID is used.`);

export const workflowPayload = z.string().describe(`#### Payload
---
The run's input as JSON, for example \`'{"userId":"u_1"}'\`. Defaults to \`{}\`.`);

export const workflowPayloadFile = z.string().describe(`#### Payload File
---
Path to a JSON file with the run's input. Use it instead of \`--payload\` for larger inputs.`);

export const workflowWait = z.boolean().describe(`#### Wait
---
Waits up to 15 minutes for the run to finish and prints its output. Fails when the run fails, and stops with \`WORKFLOW_RUN_PAUSED\` when the run pauses (it can be resumed). A run that is still going after 15 minutes is left running.`);

export const workflowRunStatus = z.enum([
  'RUNNING',
  'PAUSING',
  'PAUSED',
  'SUCCEEDED',
  'FAILED',
  'TIMED_OUT',
  'STOPPED',
  'DELETING'
]).describe(`#### Run Status Filter
---
Lists only runs with this status.`);

export const workflowStep = z.string().describe(`#### Step
---
The step to answer, by its step ID or name. Needed only when a run waits for more than one answer at a time; \`workflow show\` lists the waiting steps.`);

export const workflowRerunLimit = z.number().int().min(1).max(1000).describe(`#### Limit
---
With \`--since\`: the most new runs one command starts. Defaults to 100. When more runs failed, the output says how many remain; run the same command again to continue.`);

export const workflowCallbackResult = z.string().describe(`#### Result
---
JSON passed to the workflow as the answer, for example \`'{"approvedBy":"ana"}'\`. Without it, the answer is empty.`);

export const workflowResumeReason = z.string().describe(`#### Reason
---
A note saved with the resume in the run's history, for example what you fixed.`);

export const workflowRejectReason = z.string().describe(`#### Reason
---
Why the callback is rejected. The workflow receives it as the error message.`);

export const resourceName = z.string().describe(`#### Resource Name
---
The name of the resource as defined in your Stacktape configuration.`);

const currentWorkingDirectory = z.string().describe(`#### Current Working Directory
---
The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file.`);

export const preserveTempFiles = z.boolean().describe(`#### Preserve Temporary Files
---
If \`true\`, preserves the temporary files generated by the operation, such as the CloudFormation template and packaged resources. These files are saved to \`.stacktape/[invocation-id]\`.`);

export const dockerArgs = z.array(z.string()).describe(`#### Docker Arguments
---
Additional arguments for \`docker run\` when \`stacktape dev\` starts local workload containers.`);

export const noCache = z.boolean().describe(`#### No Cache
---
If \`true\`, disables the use of cached artifacts and forces a fresh build of compute resources.`);

export const disableDockerRemoteCache = z.boolean().describe(`#### Disable Docker Remote Cache
---
In CI, image builds for an existing stack import and export Docker's layer cache in the stack's ECR repository, so a runner without a local build cache still reuses unchanged layers. Outside CI, Docker's local build cache is used and nothing is cached in ECR. Set to \`true\` to build without the ECR cache in CI as well.`);

export const autoRollback = z.boolean().describe(`#### Auto-Rollback
---
If \`true\`, a failed deploy rolls back instead of keeping what it created. Overrides \`deploymentConfig.autoRollback\` for this deploy.
- **Without auto-rollback (default):** A failed deploy keeps what it created or updated. The stack stays in \`CREATE_FAILED\` or \`UPDATE_FAILED\`, and the next deploy continues from there.
- **With auto-rollback (\`--auto-rollback\`):** A failed update rolls back to the last successful deploy, and a failed first deploy deletes the stack. This is the default when \`deploymentConfig.triggerRollbackOnAlarms\` or \`monitoringTimeAfterDeploymentInMinutes\` is set.`);

export const autoConfirmOperation = z.boolean().describe(`#### Auto-Confirm Operation
---
Confirms an operation that would otherwise ask first: deleting a stack, an update that may delete stateful resources, creating a project that does not exist yet, and the other deletions that ask.
Without a terminal to ask in (CI, \`--agent\`, machine-readable output), such an operation fails with \`CONFIRMATION_REQUIRED\` unless this flag is set. \`--agent\` does not confirm anything.`);

export const deployRunner = z.enum(['local', 'ec2']).describe(`#### Deploy Runner
---
Controls where deployment build and packaging work runs.
- \`local\`: Run deployment locally.
- \`ec2\`: Run deployment on a configured EC2 runner in your AWS account.`);

export const showSensitiveValues = z.boolean().describe(`#### Show Secrets
---
If \`true\`, the command includes secret values in its output: database passwords, connection strings with credentials and other stack parameters Stacktape stores as sensitive, and the value a \`secret get\` reads. Without it, each of them is \`<<OMITTED>>\` in the terminal, in JSON output and in the stack-info file. Use it only where the output stays private, never in shared CI logs.`);

export const fullDeploy = z.boolean().describe(`#### Full Deploy
---
If \`true\`, deploys every change through CloudFormation. By default, when only the code of \`functions\` and container workloads changed, Stacktape updates them directly, which takes seconds instead of minutes. Changes to infrastructure always use CloudFormation.`);

export const preview = z.boolean().describe(`#### Preview
---
Deploys the stage as a short-lived preview, such as the stage of a pull request. Unless the config sets them itself, the stage gets \`stackConfig.sleep.whenIdle: true\` (it sleeps after 30 minutes without use and wakes when someone opens it) and its container services run on Spot (\`resources.useSpotInstances: true\`). A value in the config always wins, also \`sleep: false\` and \`useSpotInstances: false\`.
Only a stage that is clearly not production gets these defaults: \`stackConfig.stageType: non-production\`, a non-production type chosen in the Stacktape Console, or a name such as \`pr-12\` or \`preview\`. A stage that counts as production deploys without them.
The stage name alone never makes a deploy a preview: pass this flag, or set the environment variable \`STACKTAPE_PREVIEW=true\`, in every deploy of the preview. The Stacktape Console does this for its pull-request deploys. A deploy without it removes the defaults again.`);

export const databaseResize = z.enum(['short-pause', 'plain']).describe(`#### Database Resize
---
How this deploy changes the size of a relational database, when it changes one.
- \`short-pause\`: The database is resized before CloudFormation, with a pause of seconds, where that is possible: Aurora, and RDS for PostgreSQL, MySQL and MariaDB. The deploy takes 20 to 40 minutes longer, and on RDS the previous instance is kept, and billed, until \`stacktape database resize --finish\` or the first deploy after 24 hours deletes it. Where it is not possible, the deploy stops before it changes anything and says why; pass \`plain\` to resize such a database the plain way.
- \`plain\`: AWS restarts the database on the new size: about 2 minutes without connections.
Without this flag, a deploy in a terminal asks. A deploy that cannot ask (CI, \`--agent\`) resizes the plain way.`);

export const databaseResizeFinish = z.boolean().describe(`#### Finish
---
Finishes a resize that stopped before its end, to the sizes it was started for (or removes its record when the database no longer exists in AWS), and deletes the instance a database ran on before its resize, which is kept after an RDS resize. Its automated backups stay. Before 24 hours have passed since the resize, the command asks first.`);

export const databaseResizeStatus = z.boolean().describe(`#### Status
---
Shows which resize is in progress and which previous instance is kept until when. Changes nothing.`);

export const skipReleaseCommand = z.boolean().describe(`#### Skip Release Command
---
If \`true\`, this deploy does not run the \`releaseCommand\` of any service. Use it when you already ran the command yourself, or to deploy a fix for the command. The next deploy without this flag runs it.`);

export const disableLayerOptimization = z.boolean().describe(`#### Disable Layer Optimization
---
If \`true\`, disables the shared Lambda layer optimization. By default, Stacktape extracts shared code into Lambda layers to reduce deployment size. Use this flag to bundle all code directly into each Lambda function.`);

export const watch = z.boolean().describe(`#### Watch
---
If \`true\`, rebuilds a function or container when one of its source files changes: functions are redeployed to the dev stack and containers restart with the new build.
Frontend dev servers reload on their own. A change to the configuration file that a rebuild cannot apply is reported as needing a restart.`);

export const container = z.string().describe(`#### Container Name
---
The name of the container as defined in your container compute resource configuration.`);

export const disableEmulation = z.boolean().describe(`#### Disable Emulation
---
Affects selected local directive-resolution behavior. Dev mode still deploys its AWS dev stack and uses normal container role credentials and connection variables; this flag does not make it offline or suppress credential injection.`);

export const noTunnel = z.boolean().describe(`#### No Tunnel
---
Disables tunnels from deployed Lambda functions to your locally emulated databases. Without this flag, functions that use a local database reach it through the dev box of your account's dev network, over an encrypted AWS Systems Manager session from your machine. With it, they cannot reach local databases; use \`--remote-resources\` to connect them to the deployed databases instead. VPC functions still run in the dev network.`);

export const remoteResources = z.array(z.string()).describe(`#### Remote Resources
---
Databases and Redis run locally by default. Use this flag to connect selected resources to their deployed AWS counterparts instead. Useful when you need to test against real data or when local emulation is insufficient. Examples: \`--remote-resources myDb\`, \`--remote-resources postgres,redis\`.`);

export const resources = z.array(z.string()).describe(`#### Resources
---
Specify which resources to run in dev mode. Select functions, local containers, frontends and emulated databases. Batch jobs run in AWS and cannot be selected or skipped. Unselected functions remain in the dev stack without configured triggers. Selection limits session rebuild/watch. A dev-stack update does not build unselected functions: they keep the code they run, and status lists them with when that code was deployed. They are built when the dev stack has no code for them yet or their configuration changed, and then an unselected function that does not build fails the start. If not provided, an interactive picker is shown. Use \`all\` to run all resources without prompting. Examples: \`--resources myApi\`, \`--resources myApi,myDb\`, or \`--resources all\`.`);

export const skipResources = z.array(z.string()).describe(`#### Skip Resources
---
Exclude selectable functions, local containers, frontends and emulated databases from dev mode. Unselected functions remain deployed without their configured triggers. Selection limits session rebuild/watch. A dev-stack update does not build unselected functions: they keep the code they run, and status lists them with when that code was deployed. They are built when the dev stack has no code for them yet or their configuration changed, and then an unselected function that does not build fails the start. Batch jobs cannot be skipped with this flag. All other compatible resources will run. Useful when you want to run most resources but exclude a few. Examples: \`--skip-resources myHeavyDb\`, \`--skip-resources fn1,fn2\`.`);

export const publicResources = z.array(z.string()).describe(`#### Public
---
Gives local web services and frontends a public HTTPS address for this session, so webhooks, sign-in callbacks, a phone or a deployed function can reach them. Name the resources, comma-separated, or use \`all\` for every web service and frontend that runs in this session. Each address is a Lambda function URL in the dev stack: it is created on first use (about a minute) and stays the same until the stage is deleted. Other workloads, frontends and deployed functions that reference a public resource get its public address. Anyone who has the address can send requests to your app while the session runs; between sessions visitors see an offline page. Without this flag nothing in dev mode is reachable from the internet. These addresses do not carry WebSockets; add \`--websockets\` for that. Examples: \`--public api\`, \`--public api,web\`, \`--public all\`.`);

export const devPublicWebsockets = z.boolean().describe(`#### WebSockets
---
Gives the resources of \`--public\` addresses that carry WebSockets too, for example for a chat, live updates or a dev server's hot reload. Each such address is a CloudFront distribution in the dev stack that reaches your machine through the dev box of your account's dev network. It costs about $0.01 per hour while dev mode runs and nothing while it does not. The first start in an account and region creates the dev network and connects CloudFront to it (about 13 minutes, once); each new address takes about 4 minutes more. Later starts take a few seconds more, or about 25 seconds in total when the dev box was stopped.

An address keeps its kind: later starts serve it with WebSockets with or without this flag. Adding \`--websockets\` to a resource that has an address without WebSockets, or \`--websockets false\` to one with them, replaces its address. \`stacktape dev\` asks first; in agent mode or outside a terminal, add \`--yes\`.`);

export const devPublicPassword = z.string().describe(`#### Password
---
Asks every visitor of the public addresses of \`--public\` for this password. Browsers show a sign-in page and then keep a cookie; scripts and webhooks send it as HTTP Basic credentials with any user name. Your machine checks it before a request reaches your app, and your app sees neither. Setting the \`STACKTAPE_TUNNEL_PASSWORD\` environment variable instead keeps it out of your shell history and the process list.`);

export const outputFormat = z.enum(['jsonl', 'plain', 'tty']).describe(`#### Output Format
---
Controls the CLI output format:
- \`jsonl\`: Machine-readable NDJSON (one JSON object per line). Disables interactive UI.
- \`plain\`: Simple text output without colors or animations. Used automatically in CI or non-TTY environments.
- \`tty\`: Full interactive terminal UI with colors, spinners, and animations. Used automatically when a TTY is detected.
If not specified, the format is auto-detected from the environment. --agent implies --output-format jsonl.`);

const ui = z.enum(['auto', 'stream', 'dashboard']).describe(`#### Terminal UI
---
Controls the interactive presentation when output format is \`tty\`:
- \`auto\`: Uses native terminal scrollback for verbose phases and a fullscreen dashboard for structured deployment phases.
- \`stream\`: Keeps native terminal scrollback visible and only redraws currently active work.
- \`dashboard\`: Uses the fullscreen interactive dashboard for the whole command.
Press Ctrl+T during a command to switch views and pin that choice for the rest of the run.`);

export const agent = z.boolean().describe(`#### Agent Mode
---
Optimizes CLI output for programmatic/LLM consumption:
- Uses strict JSONL/NDJSON output (one JSON object per line)
- Disables interactive terminal UI and prompts
- Does not confirm operations: an operation that needs confirmation fails with \`CONFIRMATION_REQUIRED\` unless you add \`--yes\`
For dev command: also enables HTTP server for programmatic control.`);

export const agentPort = z.number().describe(`#### Agent Port
---
The port for the agent HTTP server. Providing this option enables agent mode, which does not confirm operations.`);

export const devAgent = z.boolean().describe(`#### Agent Mode
---
For coding agents: runs dev mode in the background with a local HTTP API for status, logs, rebuilds and database queries.
The command returns once the session is ready. Its result names the API port, the token file and the log file, and the session keeps running until \`stacktape dev stop\`. Agent mode does not confirm anything: when the project does not exist yet, creating it fails with \`CONFIRMATION_REQUIRED\` unless you add \`--yes\`. See [Agent mode in dev](https://docs.stacktape.com/using-with-ai/agent-mode-in-dev/).`);

export const devAgentPort = z.number().describe(`#### Agent Port
---
The port of the agent mode HTTP API. Implies \`--agent\`. By default, the first free port from 7331.`);

export const devStopAgentPort = z.number().describe(`#### Agent Port
---
Stops the dev agent on this port, wherever it was started.`);

export const agentChild = z.boolean().describe(`#### Agent Child (internal)
---
Internal flag used when spawning the daemon child process. Do not use directly.`);

export const cleanupContainers = z.boolean().describe(`#### Cleanup Containers
---
Removes the Docker containers that dev sessions of this project directory left behind: stopped ones, and running ones whose session has ended. With \`--stage\`, only that stage's. Use this after a crash or improper shutdown. Containers of other projects stay unless you add \`--all\`.`);

export const allDevContainers = z.boolean().describe(`#### All
---
With \`--cleanup-containers\`, removes the left-behind Stacktape dev containers of every project on this machine, not only of this project directory.`);

export const freshDb = z.boolean().describe(`#### Fresh Database
---
If \`true\`, deletes data, schema and local credential/identity files for databases prepared during startup, including unselected relay dependencies. Other persisted databases are untouched. DynamoDB Local shares storage: resetting it removes every persisted table there. The stage password can be reused.`);

export const takeOver = z.boolean().describe(`#### Take Over
---
Moves a stage that another \`stacktape dev\` session runs, on another machine or in another terminal, to this session. Without this flag, \`stacktape dev\` refuses to start a stage that runs elsewhere. With it, deployed functions reach the databases on this machine, their open database connections to the other session are closed, and the other session stops itself.`);

export const forceDevNetworkDelete = z.boolean().describe(`#### Force
---
Deletes the dev network even while \`stacktape dev\` sessions use it, or when the command cannot check for them. Those sessions lose their connection to deployed functions. Dev functions still in the network block the deletion even with this flag.`);

export const tunnelPort = z.number().int().min(1).max(65535).describe(`#### Port
---
The port on this machine that the tunnel passes requests to: the port your app or dev server listens on, for example \`3000\`. Nothing else on your machine is reachable through the tunnel.`);

export const tunnelName = z.string().describe(`#### Name
---
The tunnel's name. Each name has its own public address, which stays the same until you delete the tunnel with \`stacktape tunnel delete\`. Lowercase letters, digits and hyphens, at most 40 characters. Defaults to the name of the current directory.`);

export const tunnelPassword = z.string().describe(`#### Password
---
Asks every visitor for this password. Browsers show a sign-in page and then keep a cookie; scripts and webhooks send it as HTTP Basic credentials with any user name. Your machine checks it before a request reaches your app, and your app sees neither. Setting the \`STACKTAPE_TUNNEL_PASSWORD\` environment variable instead keeps it out of your shell history and the process list.`);

export const tunnelWebsockets = z.boolean().describe(`#### WebSockets
---
Creates the tunnel so that it carries WebSockets too, through a CloudFront distribution and the dev box of your account's dev network. It costs about $0.01 per hour while the command runs and nothing more while it does not. The first such tunnel in an account and region takes about 15 minutes to set up; later ones about 5, and later runs connect in a few seconds, or about 20 seconds when the dev box was stopped. A tunnel keeps the kind it was created with, so a name created without this flag cannot get it: use another name.`);

export const startTime = z.union([z.number(), z.string()]).describe(`#### Start Time
---
The query start time: a relative duration such as \`30m\`, an ISO timestamp or a supported numeric date value. Relative durations count back from \`--until\` (now by default).`);

export const endTime = z.union([z.number(), z.string()]).describe(`#### End Time
---
The query end time; accepts JavaScript \`Date\` inputs and defaults to now. Relative \`--since\` counts back from it. Metrics, logs and Logs Insights enforce it. When following logs, it bounds the initial backlog, and following then continues beyond it.`);

export const filter = z.string().describe(`#### Filter
---
A pattern to filter the logs. Only logs matching the pattern will be printed. For more information on filter patterns, see the [AWS documentation](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html).`);

export const raw = z.boolean().describe(`#### Raw
---
If \`true\`, prints logs in raw JSON format instead of pretty-printing them.`);

export const follow = z.boolean().describe(`#### Follow
---
If \`true\`, keeps printing new log lines as they arrive until the command is stopped. In a terminal, \`logs\` follows by default; \`--follow=false\` prints once and exits. Piped, redirected, in CI or for an agent, \`logs\` prints once unless \`--follow\` is set. Following without a terminal prints plain lines, one at a time, and ends on Ctrl+C, \`SIGTERM\`, or when the reading end of the output closes.`);

export const currentUserOnly = z.boolean().describe(`#### Current User Only
---
If \`true\`, only returns records created by the user that owns the active API key.`);

export const command = z.string().describe(`#### Command
---
This argument has different meanings depending on the command:
- With \`stacktape help\`, it specifies a command to show detailed help for.
- With \`stacktape container shell\`, it specifies a command to run inside the container to start the interactive session.`);

export const outFile = z.string().describe(`#### Output File
---
The path to the file where the operation output will be saved.`);

export const sourcePath = z.string().describe(`#### Source Path
---
The path to the directory to synchronize with the bucket. This can be an absolute path or relative to the current working directory.`);

export const bucketId = z.string().describe(`#### Bucket ID
---
The identifier of the destination bucket (either the AWS physical resource ID or the bucket name).`);

export const invalidateCdnCache = z.boolean().describe(`#### Invalidate CDN Cache
---
If \`true\`, invalidates the cache of the CDN connected to the bucket.`);

export const headersPreset = z.enum([
  'static-website',
  'gatsby-static-website',
  'single-page-app',
  'astro-static-website',
  'sveltekit-static-website',
  'nuxt-static-website'
]).describe(`#### Headers Preset
---
Configures HTTP headers of uploaded files based on a selected preset.
- \`static-website\`: Caches all content on the CDN. Browsers revalidate everything except scripts, styles and fonts in framework folders such as \`_astro/\` and \`_nuxt/\`.
- \`gatsby-static-website\`: Optimized for static websites built with Gatsby.
- \`single-page-app\`: Optimized for Single-Page Applications. Browsers revalidate HTML and keep \`static/**\` and scripts, styles and fonts in framework folders for a year. Other files get no cache header.
- \`astro-static-website\`: Optimized for Astro static sites. \`_astro/**\` assets are immutable.
- \`sveltekit-static-website\`: Optimized for SvelteKit static sites. \`_app/immutable/**\` assets are immutable.
- \`nuxt-static-website\`: Optimized for Nuxt static sites. \`_nuxt/**\` assets are immutable, except \`_nuxt/builds/**\`.`);

export const bastionResource = z.string().describe(`#### Bastion Resource Name
---
The name of the bastion resource as defined in your Stacktape configuration.`);

export const localTunnelingPort = z.number().describe(`#### Local Tunneling Port
---
Specifies the local port for tunneling when using the \`bastion tunnel\` command. If not specified, Stacktape automatically selects an available port.`);

export const paramName = z.string().describe(`#### Parameter Name
---
The name of the resource parameter.`);

export const env = z.array(z.string()).describe(`#### Environment Variables
---
Repeat this option to add \`NAME=value\` strings to \`cliArgs.env\`. Your config must map them to the script's \`environment\`.`);

export const scriptName = z.string().describe(`#### Script Name
---
The name of the script to run, which must be defined in the \`scripts\` section of your configuration.`);

export const assumeRoleOfResource = z.string().describe(`#### Assume Role of Resource
---
The name of the deployed resource whose IAM role should be assumed during script execution.`);

export const apiKey = z.string().describe(`#### API Key
---
Your Stacktape API key. Use this only in your own terminal or CI secret store. Do not paste API keys into chat transcripts, shell history, or logs. For local interactive use, prefer \`stacktape login\`.`);

export const starterId = z.string().describe(`#### Starter ID
---
ID of the starter project to download.`);

export const starterProject = z.boolean().describe(`#### Starter Project
---
Download a starter project instead of analyzing the current folder.`);

export const projectDirectory = z.string().describe(`#### Project Directory
---
The root directory where the project configuration should be generated.`);

export const initializeProjectTo = z.string().describe(`#### Initialize Project To
---
Folder for the starter project. If it isn't empty, \`init\` asks before deleting everything inside, including hidden files.`);

export const configFormat = z.enum(['yaml', 'typescript']).describe(`#### Config Format
---
Configuration file format: \`typescript\` (\`stacktape.ts\`) or \`yaml\` (\`stacktape.yml\`).`);

export const headless = z.boolean().describe(`#### Headless
---
Run in the terminal without opening the browser, for CI, containers, or coding agents. It asks no questions, chooses defaults and lists them, saves the config, and deploys nothing.`);

export const noBrowser = z.boolean().describe(`#### No Browser
---
Print the URL instead of opening a browser. \`init\` still starts the wizard, and \`login\`, \`aws login\` and \`aws-profile create\` still wait for sign-in. Useful for a forwarded port, another device, or a different browser.`);

export const infrastructureType = z.enum(['low-cost', 'standard', 'production']).describe(`#### Infrastructure Type
---
Sets server and database sizes, copy count, and backup retention. Without this flag, \`init\` picks sizes based on your project.
- **\`low-cost\`**: smallest server and database sizes, one copy, and 1 day of backups.
- **\`standard\`**: medium sizes, one copy that scales up to three, and 7 days of backups.
- **\`production\`**: larger sizes, at least two copies, a standby database, and 14 days of backups.`);

export const codingAgent = z.enum(['auto', 'claude-code', 'codex', 'none']).describe(`#### Coding Agent
---
Coding agent to use if local analysis needs help. It runs on your own subscription and sends read files to Anthropic or OpenAI, never to Stacktape.
- **\`auto\`** (default): use an installed coding agent if local analysis needs help.
- **\`claude-code\`** / **\`codex\`**: use that agent, and fail if it isn't installed.
- **\`none\`**: skip coding agents and analyze project files locally only.`);

export const newVersion = z.string().describe(`#### New Version
---
The version of Stacktape to install.`);

export const limit = z.number().describe(`#### Limit
---
Maximum number of items to return.`);

export const stackName = z.string().describe(`#### Stack Name
---
The name of the CloudFormation stack (format: projectName-stage).`);

export const resourcesToSkip = z.array(z.string()).describe(`#### Resources to Skip
---
A list of logical resource IDs to skip during rollback. Use this when a rollback fails because certain resources cannot be restored to their previous state.`);

export const secretName = z.string().describe(`#### Secret Name
---
The name of the secret in AWS Secrets Manager.`);

export const secretValue = z.string().describe(`#### Secret Value
---
The value to store in the secret. For sensitive values, consider using --file instead.`);

export const secretFile = z.string().describe(`#### Secret File
---
Path to a file whose contents will be stored as the secret value.`);

export const forceUpdate = z.boolean().describe(`#### Force Update
---
If the secret already exists, update it without prompting for confirmation.`);

export const logsQuery = z.string().describe(`#### Logs Query
---
CloudWatch Logs Insights query string. Example: "fields @timestamp, @message | filter @message like /ERROR/ | limit 50"`);

export const metric = z.string().describe(`#### Metric Name
---
CloudWatch metric name (e.g., Invocations, Errors, CPUUtilization).`);

export const period = z.number().describe(`#### Metric Period
---
Aggregation period in seconds (default: 300).`);

export const stat = z.string().describe(`#### Metric Statistic
---
Statistic to retrieve: Sum, Average, Maximum, Minimum, p99 (default: Average).`);

export const alarmState = z.string().describe(`#### Alarm State Filter
---
Filter alarms by state: OK, ALARM, or INSUFFICIENT_DATA.`);

export const taskArn = z.string().describe(`#### Task ARN
---
Specific ECS task ARN to connect to.`);

export const sqlQuery = z.string().describe(`#### SQL Query
---
One read-only statement starting with SELECT, WITH, VALUES, SHOW, DESCRIBE, DESC, or EXPLAIN.`);

export const queryTimeout = z.number().describe(`#### Query Timeout
---
Time in milliseconds to wait for a PostgreSQL query (default 30000). MySQL ignores this option.`);

export const sdkService = z.string().describe(`#### AWS SDK Service
---
AWS service name (e.g., lambda, dynamodb, s3, logs).`);

export const sdkCommand = z.string().describe(`#### AWS SDK Command
---
AWS SDK command name (e.g., ListFunctions, Scan, GetObject).`);

export const sdkInput = z.string().describe(`#### AWS SDK Input
---
JSON string containing the command input parameters.`);

export const dbOperation = z.string().describe(`#### Database Operation
---
The operation to perform (varies by database type).`);

export const dynamoPk = z.string().describe(`#### DynamoDB Partition Key
---
JSON object with partition key name and value (e.g., '{"id": "123"}').`);

export const dynamoSk = z.string().describe(`#### DynamoDB Sort Key
---
JSON object with sort key name and value (e.g., '{"timestamp": 12345}').`);

export const dbIndex = z.string().describe(`#### Database Index
---
Index name. For DynamoDB: secondary index to query. For OpenSearch: index to search.`);

export const redisKey = z.string().describe(`#### Redis Key
---
The key name to operate on.`);

export const redisPattern = z.string().describe(`#### Redis Key Pattern
---
Pattern for matching keys (default: *). Supports glob-style patterns.`);

export const redisSection = z.string().describe(`#### Redis Info Section
---
Specific section of Redis INFO output (e.g., server, memory, stats).`);

export const documentId = z.string().describe(`#### Document ID
---
ID of the document to retrieve (for OpenSearch get operation).`);

export const onlyWorkloads = z.array(z.string()).describe(`#### Only Workloads
---
Package only the specified workloads. Provide a comma-separated list of workload names to package.
Other workloads will be skipped. Example: \`--only-workloads myFunction,myContainer\`.`);

export const withPackage = z.boolean().describe(`#### With Package
---
If \`true\`, validates workload packaging in addition to resolving the configuration and template.`);

export const thorough = z.boolean().describe(`#### Thorough
---
If \`true\`, validates workload packaging and asks AWS CloudFormation to validate the synthesized template. A template over 51,200 bytes is validated from a temporary object in the stack's deployment bucket; before the first deploy there is none, so the result reports checked.cloudformation false with a warning.`);

export const rollbackVersion = z.string().describe(`#### Rollback Version
---
The target deployment version to rollback to (e.g., \`v000003\`). Use \`--list-versions\` to see available versions.`);

export const rollbackSteps = z.number().describe(`#### Rollback Steps
---
Number of versions to rollback. Defaults to \`1\` (previous version). For example, \`--rollback-steps 2\` rolls back two versions.`);

export const listVersions = z.boolean().describe(`#### List Versions
---
Lists available deployment versions that can be rolled back to, then exits without performing a rollback.`);

export const ssoStartUrl = z.string().describe(`#### SSO Start URL
---
The start URL of your organization's AWS access portal (IAM Identity Center), for example \`https://acme.awsapps.com/start\`. Giving it creates a profile that signs in through your browser instead of with an access key.`);

export const browserSignIn = z.boolean().describe(`#### Browser Sign-In
---
Creates a profile that signs in with your browser on AWS's own sign-in page, as a root user or an IAM user, instead of with an access key. Stacktape gets temporary credentials and renews them by itself for up to 12 hours. An IAM user needs the \`signin:AuthorizeOAuth2Access\` and \`signin:CreateOAuth2Token\` permissions, which AdministratorAccess includes.`);

export const ssoRegion = z.string().describe(`#### SSO Region
---
The AWS region your organization's IAM Identity Center is in, for example \`eu-west-1\`. Ask whoever manages your AWS access if you're not sure.`);

export const ssoAccountId = z.string().describe(`#### AWS Account ID
---
The 12-digit ID of the AWS account the profile signs in to. Without it, you choose from the accounts your sign-in can use; when there is only one, it is used.`);

export const ssoRoleName = z.string().describe(`#### Role Name
---
The IAM Identity Center role (permission set) the profile uses in that account, for example \`AdministratorAccess\`. Without it, you choose from your roles there; when there is only one, it is used.`);

// ============ Arg Groups ============

export const universalArgs = {
  profile: profile.optional(),
  logLevel: logLevel.optional(),
  quiet: quiet.optional(),
  help: help.optional(),
  awsAccount: awsAccount.optional(),
  agent: agent.optional(),
  outputFormat: outputFormat.optional(),
  ui: ui.optional()
};

export const localUniversalArgs = {
  profile: profile.optional(),
  logLevel: logLevel.optional(),
  quiet: quiet.optional(),
  help: help.optional(),
  agent: agent.optional(),
  outputFormat: outputFormat.optional(),
  ui: ui.optional()
};

export const stackArgs = {
  stage: stage.optional(),
  region: awsRegion.optional(),
  projectName: projectName.optional()
};

export const configDependentArgs = {
  configPath: configPath.optional(),
  currentWorkingDirectory: currentWorkingDirectory.optional()
};

export const localConfigDependentArgs = {
  configPath: configPath.optional(),
  currentWorkingDirectory: currentWorkingDirectory.optional()
};

// ============ Arg Aliases ============

export const argAliases = {
  stage: 's',
  configPath: 'cp',
  profile: 'p',
  preserveTempFiles: 'ptf',
  region: 'r',
  resourceName: 'rn',
  watch: 'w',
  command: 'cmd',
  disableEmulation: 'de',
  logLevel: 'll',
  filter: 'f',
  startTime: 'st',
  raw: 'rw',
  dockerArgs: 'da',
  sourcePath: 'sp',
  bucketId: 'bi',
  currentWorkingDirectory: 'cwd',
  noCache: 'nc',
  env: 'env',
  outFile: 'out',
  autoConfirmOperation: ['aco', 'yes', 'y'],
  showSensitiveValues: 'ssv',
  help: 'h',
  container: 'cnt',
  invalidateCdnCache: 'icc',
  headersPreset: 'hp',
  scriptName: 'scn',
  newVersion: 'nv',
  projectDirectory: 'pd',
  fullDeploy: 'fd',
  skipReleaseCommand: 'src',
  apiKey: 'ak',
  awsAccount: 'aa',
  initializeProjectTo: 'ipt',
  paramName: 'pn',
  bastionResource: 'br',
  projectName: 'prj',
  starterId: 'sid',
  starterProject: 'sp',
  assumeRoleOfResource: 'aror',
  configFormat: 'cf',
  localTunnelingPort: 'ltp',
  disableDockerRemoteCache: 'drc',
  resourcesToSkip: 'rts',
  disableLayerOptimization: 'dlo',
  noTunnel: 'nt',
  remoteResources: 'rr',
  resources: 'res',
  skipResources: 'sr',
  public: 'pub',
  agent: 'ag',
  agentPort: 'ap',
  outputFormat: 'ofmt',
  ui: 'ui',
  limit: 'lim',
  stackName: 'sn',
  secretName: 'secn',
  secretValue: 'secv',
  secretFile: 'secf',
  forceUpdate: 'fu',
  query: 'q',
  metric: 'met',
  period: 'per',
  stat: 'st',
  state: 'sta',
  taskArn: 'ta',
  organizationName: 'onm',
  organizationId: 'oid',
  issueId: 'iid',
  issueStatus: 'is',
  incidentId: 'incid',
  incidentStatus: 'incs',
  onlyWorkloads: 'ow',
  targetVersion: 'tv',
  rollbackSteps: 'rbs',
  listVersions: 'lv'
} as const;

// ============ Combined Args Schema ============

export const allCliArgsSchema = z.object({
  value: z.string().optional(),
  help: help.optional(),
  stage: stage.optional(),
  configPath: configPath.optional(),
  disableEmulation: disableEmulation.optional(),
  profile: profile.optional(),
  preserveTempFiles: preserveTempFiles.optional(),
  region: awsRegion.optional(),
  resourceName: resourceName.optional(),
  bastionResource: bastionResource.optional(),
  paramName: paramName.optional(),
  container: container.optional(),
  watch: watch.optional(),
  noTunnel: noTunnel.optional(),
  remoteResources: remoteResources.optional(),
  command: command.optional(),
  logLevel: logLevel.optional(),
  quiet: quiet.optional(),
  startTime: startTime.optional(),
  filter: filter.optional(),
  raw: raw.optional(),
  follow: follow.optional(),
  currentUserOnly: currentUserOnly.optional(),
  dockerArgs: dockerArgs.optional(),
  sourcePath: sourcePath.optional(),
  bucketId: bucketId.optional(),
  currentWorkingDirectory: currentWorkingDirectory.optional(),
  noCache: noCache.optional(),
  disableDockerRemoteCache: disableDockerRemoteCache.optional(),
  starterId: starterId.optional(),
  starterProject: starterProject.optional(),
  env: env.optional(),
  scriptName: scriptName.optional(),
  outFile: outFile.optional(),
  autoRollback: autoRollback.optional(),
  autoConfirmOperation: autoConfirmOperation.optional(),
  showSensitiveValues: showSensitiveValues.optional(),
  invalidateCdnCache: invalidateCdnCache.optional(),
  headersPreset: headersPreset.optional(),
  newVersion: newVersion.optional(),
  projectDirectory: projectDirectory.optional(),
  initializeProjectTo: initializeProjectTo.optional(),
  fullDeploy: fullDeploy.optional(),
  skipReleaseCommand: skipReleaseCommand.optional(),
  databaseResize: databaseResize.optional(),
  preview: preview.optional(),
  finish: databaseResizeFinish.optional(),
  showStatus: databaseResizeStatus.optional(),
  runner: deployRunner.optional(),
  disableLayerOptimization: disableLayerOptimization.optional(),
  apiKey: apiKey.optional(),
  awsAccount: awsAccount.optional(),
  projectName: projectName.optional(),
  organizationName: organizationName.optional(),
  organizationId: organizationId.optional(),
  issueId: issueId.optional(),
  issueStatus: issueStatus.optional(),
  incidentId: incidentId.optional(),
  incidentStatus: incidentStatus.optional(),
  aiProvider: aiProvider.optional(),
  codingAgents: codingAgents.optional(),
  incidentWatchTimeoutSeconds: incidentWatchTimeoutSeconds.optional(),
  incidentWatchStabilitySeconds: incidentWatchStabilitySeconds.optional(),
  assumeRoleOfResource: assumeRoleOfResource.optional(),
  configFormat: configFormat.optional(),
  localTunnelingPort: localTunnelingPort.optional(),
  resourcesToSkip: resourcesToSkip.optional(),
  resources: resources.optional(),
  skipResources: skipResources.optional(),
  public: publicResources.optional(),
  agent: agent.optional(),
  agentPort: agentPort.optional(),
  agentChild: agentChild.optional(),
  outputFormat: outputFormat.optional(),
  ui: ui.optional(),
  cleanupContainers: cleanupContainers.optional(),
  all: allDevContainers.optional(),
  freshDb: freshDb.optional(),
  takeOver: takeOver.optional(),
  force: forceDevNetworkDelete.optional(),
  port: tunnelPort.optional(),
  name: tunnelName.optional(),
  password: tunnelPassword.optional(),
  websockets: tunnelWebsockets.optional(),
  limit: limit.optional(),
  stackName: stackName.optional(),
  secretName: secretName.optional(),
  secretValue: secretValue.optional(),
  secretFile: secretFile.optional(),
  forceUpdate: forceUpdate.optional(),
  query: logsQuery.optional(),
  metric: metric.optional(),
  period: period.optional(),
  stat: stat.optional(),
  state: alarmState.optional(),
  taskArn: taskArn.optional(),
  operation: dbOperation.optional(),
  pk: dynamoPk.optional(),
  sk: dynamoSk.optional(),
  index: dbIndex.optional(),
  key: redisKey.optional(),
  pattern: redisPattern.optional(),
  section: redisSection.optional(),

  id: documentId.optional(),
  onlyWorkloads: onlyWorkloads.optional(),
  withPackage: withPackage.optional(),
  thorough: thorough.optional(),
  targetVersion: rollbackVersion.optional(),
  rollbackSteps: rollbackSteps.optional(),
  listVersions: listVersions.optional(),
  headless: headless.optional(),
  noBrowser: noBrowser.optional(),
  codingAgent: codingAgent.optional(),
  infrastructureType: infrastructureType.optional(),
  ssoStartUrl: ssoStartUrl.optional(),
  ssoRegion: ssoRegion.optional(),
  ssoAccountId: ssoAccountId.optional(),
  ssoRoleName: ssoRoleName.optional(),
  browserSignIn: browserSignIn.optional()
});

// Inferred type from Zod schema
export type StacktapeCliArgs = z.infer<typeof allCliArgsSchema>;
