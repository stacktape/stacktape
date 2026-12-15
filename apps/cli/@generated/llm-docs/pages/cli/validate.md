# validate

`stacktape validate` loads your config, resolves all resources, checks security posture and missing secrets, and synthesizes the CloudFormation template in memory without changing your stack. Add `--with-package` to package workloads, `--thorough` to also call CloudFormation `ValidateTemplate`, or `--out` to write the validated YAML template to disk.

## Usage

```bash
stacktape validate --stage dev --region eu-west-1
```

Pass `--stage` unless you have a default stage, and `--region` unless your config or defaults set it (with no local AWS credentials and several connected AWS accounts, add `--aws-account`). `validate` leaves AWS resources untouched and skips organization [guardrails](/guardrails/overview), which run during `deploy` and `diff`.

## Validation levels

Three levels, each building on the previous one:

### Default — config, resources, and template

Loads the config, resolves resources, checks security findings and missing secrets, and synthesizes the CloudFormation template in memory. Fastest check for broken references or invalid properties.

```bash
stacktape validate --stage dev --region eu-west-1
```

### With packaging — add `--with-package`

Also packages every Lambda function and container workload to catch missing entry files or build errors.

```bash
stacktape validate --stage dev --region eu-west-1 --with-package
```

### Thorough — add `--thorough`

Implies `--with-package` and calls CloudFormation `ValidateTemplate`.

Templates up to 51,200 bytes are sent inline. Larger templates (including most web-service stacks) are uploaded to a temporary object in the stack's deployment bucket, validated, and deleted immediately. Before the first deploy, no deployment bucket exists yet, so a larger template skips CloudFormation validation with a warning (`checked.cloudformation: false` in `--agent` output) and is validated on the first deploy instead.

```bash
stacktape validate --stage dev --region eu-west-1 --thorough
```

## Security findings by stage purpose

`validate` runs the same security posture checks that [`deploy`](/cli/deploy) reports to the Stacktape Console (public databases or buckets, overly wide IAM statements, credentials in environment variables, and similar). Security findings never fail validation.

Severity depends on whether the stage is production. Rules that only matter once users depend on the stack (deletion protection, backups, termination protection, multiple container instances) are listed separately under "before production" for non-production stages.

| Finding | Production | Other stages |
|---------|------------|--------------|
| Database or OpenSearch domain reachable from the internet | `HIGH` | `LOW` |
| Public load balancer without a web application firewall | `MEDIUM` | `LOW` |
| Queue without a dead-letter queue | `LOW` | `INFO` |
| Database without deletion protection, data store without backups | `MEDIUM` | listed under "before production" |
| Stack without termination protection, container service with one instance | `LOW` | listed under "before production" |
| Public bucket, wide IAM statement, secret in an environment variable | same in every stage | same in every stage |

Wide IAM statements keep their severity on non-production stages because dev stages often share an AWS account with production.

A stage counts as production when [`stackConfig.stageType`](/configuration/stages-and-environments#production-and-non-production-stages) is `production`. Otherwise Stacktape uses the stage type set in the Console (when `validate` connects to the Console, such as via `--aws-account`), and falls back to the stage name: `prod`, `production`, `prd`, and `live` (alone, as a segment like `prod-eu`, or with a number like `prod2`) count as production, while rehearsal names (`pre-prod`, `prod-test`) do not. Set `stageType` explicitly when your production stage uses another name so `validate` and `deploy` always agree:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' })
  });

  return {
    stackConfig: { stageType: 'production' },
    resources: {
      api
    }
  };
});
```


Example output for a non-production stage:

```text
Security posture: 1 low (stage `dev` is non-production by its name).
  [LOW] mainDatabase: Database reachable from the internet (HIGH in production)
Also fix before production (not reported for this stage):
  [LOW] web: Production container service runs a single instance
  [LOW] Production stack without termination protection
```

With `--agent`, the result's `security` object includes `stage` (`name`, `purpose`, `decidedBy`: `stackConfig.stageType`, `stacktape-console`, or `stage-name`), `findings` (with `severity` and `productionSeverity` when higher), `productionOnlyFindings`, and `exposure`.

## Missing secrets

A `$Secret` that does not exist yet in the region is reported as a warning, not a failure. `validate` uses a placeholder reference so the rest of the config is still checked.

```text
[!] Secret my-app-cache does not exist in eu-west-1 yet. It holds a generated database password: stacktape dev creates it when it starts, and stacktape deploy creates it before it deploys (in a terminal it asks first). To create it yourself, run stacktape secret set my-app-cache with a JSON value that has a `password` key.
```

For non-generated secrets (such as API keys), create them in the Console under **Configuration** → **Secrets** or with [`stacktape secret set`](/cli/secret-set) before non-interactive deploys. With `--agent`, missing secrets appear in `missingSecrets` (`name`, `jsonKeys`, `generated`).

## Saving the validated template

Pass `--out <path>` to write the validated YAML template to disk once all requested checks succeed (including packaged artifact references when `--with-package` or `--thorough` is set). Use [`synth`](/cli/synth) when you only need a fast, un-packaged template file, and [`diff`](/cli/diff) to compare against a deployed stack.

## Examples

Validate a production stage:

```bash
stacktape validate --stage production --region us-east-1
```

Validate a config at a custom path:

```bash
stacktape validate --stage dev --region eu-west-1 --config ./infra/stacktape.ts
```

Package workloads, run CloudFormation validation, and save the template:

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

- [`synth`](/cli/synth): writes an un-packaged CloudFormation template immediately (YAML or JSON).
- [`diff`](/cli/diff): previews changes against an already deployed stack.
- [`deploy`](/cli/deploy): deploys or updates the stack on AWS.
- [`package`](/cli/package): packages workloads and writes artifacts to disk for inspection.

## FAQ

### Does validate create or modify any AWS resources?

No stack resources are created, updated, or deleted. With `--thorough`, templates over 51,200 bytes are uploaded as a temporary object in the stack's existing deployment bucket and deleted immediately after CloudFormation `ValidateTemplate` runs (or skipped with a warning before the first deploy).

### How is validate different from synth?

[`synth`](/cli/synth) writes an un-packaged template right away (YAML or JSON). `validate` checks config, security posture, missing secrets, and optional packaging or CloudFormation validation first, and writes YAML only when you pass `--out`.

### What errors does --thorough catch that the default level misses?

Default validation catches config errors and synthesis failures. `--thorough` also catches workload packaging errors and CloudFormation template errors (unless the template exceeds 51,200 bytes on an undeployed stack), though AWS quotas and runtime IAM checks still happen at deploy time.
