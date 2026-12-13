# validate

`stacktape validate` loads your Stacktape configuration, resolves all resources, checks security posture, and synthesizes the CloudFormation template in memory without changing your stack. Add `--with-package` to also package workloads, `--thorough` to request CloudFormation validation, or `--out` to save the validated YAML template.

## Usage

Pass `--stage` unless you've set a default stage. You can omit `--region` if your config, `AWS_DEFAULT_REGION`, `defaults set`, or AWS profile supplies the region. `deploy` and `diff` check the organization's [guardrails](/guardrails/overview); `validate` skips them.

```bash
stacktape validate --stage dev --region eu-west-1
```

It does not create, update, or delete any stack resources and does not require a deployed stack.

## Validation levels

`validate` supports three levels, each building on the previous one:

### Default — config, resources, and template

Loads the config, resolves all resources, checks security findings and missing secrets, and synthesizes the CloudFormation template in memory. Fastest option for catching broken resource references and invalid property values.

```bash
stacktape validate --stage dev --region eu-west-1
```

### With packaging — add `--with-package`

Also packages every Lambda function and container workload, catching missing entry files or broken build settings.

```bash
stacktape validate --stage dev --region eu-west-1 --with-package
```

### Thorough — add `--thorough`

Implies `--with-package` (you do not need both) and calls CloudFormation `ValidateTemplate`. CloudFormation accepts a template of up to 51,200 bytes with the request; a larger one (an ordinary web-service stack is already larger) is uploaded to a temporary object in the stack's deployment bucket, validated from there and deleted. Before the first deploy the stack has no deployment bucket, and `validate` does not create one. A larger template then gets a warning: the `--agent` result reports `checked.cloudformation: false` and lists the warning under `warnings`. The first deploy validates it. This check requires AWS credentials and does not create or modify a stack; its only write is that temporary object.

```bash
stacktape validate --stage dev --region eu-west-1 --thorough
```

## Security findings by stage purpose

`validate` also checks the configuration for security findings, the same ones [`deploy`](/cli/deploy) reports to the Stacktape Console: a database reachable from the internet, a public bucket, an IAM statement that allows every action, a credential pasted into an environment variable, and similar. A finding never fails validation.

How severe a finding is depends on whether the stage is production. A password-protected database open to the internet is a reasonable default for a dev or preview stage, so it is `LOW` there and `HIGH` in production. Rules that only matter once real users depend on the stack, such as deletion protection, backups, termination protection and running two container instances, are not reported for other stages; `validate` lists them separately so you know what to fix before production.

| Finding | Production | Other stages |
|---------|------------|--------------|
| Database or OpenSearch domain reachable from the internet | `HIGH` | `LOW` |
| Public load balancer without a web application firewall | `MEDIUM` | `LOW` |
| Queue without a dead-letter queue | `LOW` | `INFO` |
| Database without deletion protection, data store without backups | `MEDIUM` | listed under "before production" |
| Stack without termination protection, container service with one instance | `LOW` | listed under "before production" |
| Public bucket, wide IAM statement, secret in an environment variable | same in every stage | same in every stage |

Wide IAM statements keep their severity because dev stages often share the AWS account with production, so a role that can do anything in the account reaches production too.

A stage is production when [`stackConfig.stageType`](/configuration/stages-and-environments#production-and-non-production-stages) is `production`. Without that setting, `deploy` uses the type you chose when you created the stage in the Stacktape Console; `validate` does not contact the Console when it runs on local AWS credentials, so it skips this step unless you pass `--aws-account`. Otherwise the stage name decides: `prod`, `production`, `prd` and `live`, alone, as a segment (`prod-eu`) or followed by a number (`prod2`), count as production, and names with a rehearsal marker (`pre-prod`, `prod-test`) do not. The same answer decides incident handling and the delete-production permission in the Console. Set `stageType` when your production stage has another name, so `validate` and `deploy` always agree:

```yaml
stackConfig:
  stageType: production
```

For a non-production stage, the output looks like this:

```text
Security posture: 1 low (stage `dev` is non-production by its name).
  [LOW] mainDatabase: Database reachable from the internet (HIGH in production)
Also fix before production (not reported for this stage):
  [LOW] web: Production container service runs a single instance
  [LOW] Production stack without termination protection
```

With `--agent`, the result's `security` object carries `stage` (`name`, `purpose` and `decidedBy`: `stackConfig.stageType`, `stacktape-console` or `stage-name`), `findings` with each finding's `severity` for this stage and, when production rates it higher, its `productionSeverity`, `productionOnlyFindings`, and `exposure`. `deploy` returns the same object, reports the stage's `findings` to the Console, and only counts the production-only findings in its output.

## Missing secrets

A `$Secret` whose secret does not exist yet in the region is a finding, not a failure: `validate` reports it and checks the rest of the configuration, with a placeholder reference in the template. This is the normal state after [`init`](/cli/init), which keeps a generated database or Redis password in a secret it does not create.

```text
[!] Secret my-app-cache does not exist in eu-west-1 yet. It holds a generated database password: stacktape dev creates it when it starts, and stacktape deploy creates it before it deploys (in a terminal it asks first). To create it yourself, run stacktape secret set my-app-cache with a JSON value that has a `password` key.
```

For a missing value such as an API key, `deploy` and `dev` prompt in a terminal. In non-interactive runs they stop, so create the secret first with [`secret set`](/cli/secret-set). With `--agent`, `validate` lists missing secrets in `missingSecrets`. Each entry includes `name`, the `jsonKeys` the config reads, and `generated`, which indicates whether Stacktape can generate the value.

## When to use validate

- **Before deploying:** Catch config errors before CloudFormation runs. Add `--with-package` to check the build too.
- **In pull-request CI:** Run `validate` (or `validate --thorough`) as a gate before merging to a deploy branch.
- **After config refactors:** Confirm that renamed stages, reorganized resources, or changed packaging settings still synthesize cleanly.

## Inspecting the validated template

By default, `validate` keeps the template in memory. Add `--out <path>` to write the validated template as YAML once every requested check passes. With `--with-package` or `--thorough`, the written template includes packaged artifact and generated Lambda layer references.

Use [`synth`](/cli/synth) when you only want the faster, un-packaged template file. Use [`diff`](/cli/diff) to compare your config against a live stack.

## Important flags

| Flag | What it does |
|------|-------------|
| `--with-package` | Packages Lambda functions and container workloads during validation. |
| `--thorough` | Implies `--with-package` and calls CloudFormation `ValidateTemplate`. Templates over 51,200 bytes use a temporary object in the stack's deployment bucket; before the first deploy they are skipped with a warning. |
| `--out` | Writes the validated YAML template to disk once all requested checks succeed. |
| `--stage` | Required unless saved with `defaults set`. Stage name used for synthesis (for example `dev`, `staging`, `production`). |
| `--region` | Required unless resolved from config, `AWS_DEFAULT_REGION`, `defaults set`, or AWS profile. |
| `--config` | Path to your config file if it is not in the default location. |
| `--agent` | Emits JSONL/NDJSON output and disables the interactive terminal UI. |

## Examples

Validate a production stage in `us-east-1`:

```bash
stacktape validate --stage production --region us-east-1
```

Validate a config at a custom path:

```bash
stacktape validate --stage dev --region eu-west-1 --config ./infra/stacktape.ts
```

Run packaging and CloudFormation validation, then save the validated YAML template:

```bash
stacktape validate --stage ci --region eu-west-1 --thorough --out ./validated-template.yaml
```

Emit JSONL output for CI or coding agents:

```bash
stacktape validate --stage dev --region eu-west-1 --agent
```

## Flags reference


## CLI Options: `stacktape validate`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `-s, --stage` | yes | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-o, --out` | no | `string` | Output File — The path to the file where the operation output will be saved. | - |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--thorough` | no | `boolean` | Thorough — If `true`, validates workload packaging and asks AWS CloudFormation to validate the synthesized template. A template over 51,200 bytes is validated from a temporary object in the stack's deployment bucket; before the first deploy there is none, so the result reports checked.cloudformation false with a warning. | - |
| `--with-package` | no | `boolean` | With Package — If `true`, validates workload packaging in addition to resolving the configuration and template. | - |


## Related commands

- [`synth`](/cli/synth): writes an un-packaged CloudFormation template immediately (YAML or JSON). Use `validate --with-package --out ...` when you need the packaged template.
- [`diff`](/cli/diff): previews changes against an already deployed stack.
- [`deploy`](/cli/deploy): deploys or updates the stack on AWS.
- [`package`](/cli/package): packages workloads and writes artifacts to disk for inspection.

## FAQ

### Does validate create or modify any AWS resources?

`validate` leaves stack resources unchanged and needs no deployed stack. Initialization reads AWS account identity and metadata used during synthesis. With `--thorough`, CloudFormation's read-only `ValidateTemplate` checks the template; for templates over 51,200 bytes, Stacktape uploads a temporary object to the stack's existing deployment bucket and deletes it right after (or skips the check with a warning if the stack has never been deployed).

### How is validate different from synth?

Both synthesize your config into a CloudFormation template. [`synth`](/cli/synth) writes an un-packaged template right away (default `compiled-template.yaml`, YAML or JSON). `validate` runs config, security-posture, missing-secret, and optional packaging/CloudFormation checks first and writes a YAML template only if you pass `--out`.

### Do I need AWS credentials to run validate in CI?

Stacktape normally needs an AWS identity because the account ID is part of deterministic names and synthesized ARNs. When you are signed in and the machine has no AWS credentials, `validate` uses the AWS account connected in the Stacktape Console, as `deploy` does; with more than one connected account, pass `--aws-account`. `--thorough` additionally calls CloudFormation's `ValidateTemplate` API, and for a template over 51,200 bytes writes and deletes a temporary object in the stack's deployment bucket. Use a CI profile scoped to the intended account that can read the stack and write to that bucket.

### What errors does --thorough catch that the default level misses?

Default validation catches config errors and synthesis failures. `--thorough` also catches workload packaging errors and CloudFormation template validation errors (unless the template exceeds 51,200 bytes on an undeployed stack, in which case `checked.cloudformation` is `false` with a warning). A successful check doesn't guarantee that AWS quotas and IAM permissions will allow the deployment.

### Can I use validate with AI agents or in scripts?

Yes. Pass `--agent` for JSONL/NDJSON output (one JSON object per line) with no interactive UI, or `--json` for NDJSON output without agent-specific behaviors.
