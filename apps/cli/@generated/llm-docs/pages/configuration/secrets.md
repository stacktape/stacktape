# Secrets

Store sensitive values such as API keys, tokens, and database passwords in AWS Secrets Manager and reference them in `stacktape.ts` with the `$Secret()` [directive](/configuration/directives). Your config holds only the reference, never the value. At deploy time, Stacktape turns `$Secret()` into a CloudFormation dynamic reference (or a Secrets Manager ARN in container `secrets`), pinned to the secret's current version.

## Why use secrets

AWS Secrets Manager encrypts secrets with KMS in your AWS account. IAM controls who can read them. Using `$Secret()` keeps the value out of your config and CloudFormation template. Avoid printing it in CI, where command output can end up in build logs.

Values that belong in secrets:

- Database passwords
- Third-party API keys (Stripe, Twilio, SendGrid)
- OAuth client secrets
- Bot tokens (Discord, Slack)
- Encryption keys and signing secrets

## When NOT to use secrets

Keep non-sensitive configuration directly in `stacktape.ts` or in [variables](/configuration/variables-and-reuse):

- Public API URLs or endpoint addresses
- Feature flags and numeric thresholds
- Region names, stage identifiers, or app names
- Any value you would be fine seeing in a git log

AWS Secrets Manager charges a monthly fee per secret plus per-API-call fees. Avoid storing non-sensitive values there when plain config works.

## Creating secrets

Create secrets with the CLI or the Stacktape Console. Secrets belong to a single AWS account and region.

### Using the CLI

Run [`stacktape secret set`](/cli/secret-set) in your project directory. It asks for the value and uses the region from
your config. Pass `--region` to choose another region.

```bash cli-check=defaults:region
stacktape secret set stripe-key
```

To store the content of a file, such as a JSON service-account key:

```bash cli-check=defaults:region
stacktape secret set firebase-creds --file ./key.json
```

In CI, pipe the value from a CI variable. `--force-update` overwrites an existing secret instead of asking:

```bash cli-check=defaults:region
echo "$STRIPE_KEY" | stacktape secret set production-stripe-key --force-update
```

See the [`secret set` CLI reference](/cli/secret-set) for supported options.

### Using the Stacktape Console

Open **Secrets** in the [Stacktape Console](/stacktape-console/console-overview), pick an AWS account and region, and
click **Create new secret**. You can sort the table by name, last access, creation date, last update, or description.
For long lists, use the page controls. Each row has actions to view, edit, or delete the secret.


> Screenshot: Stacktape Console Secrets page showing a table of secrets with name, date columns, description, and action icons for view, edit, and delete Caption: Manage secrets per AWS account and region in the Stacktape Console.


## Referencing secrets with $Secret()

Reference a secret by name with `$Secret('secret-name')`, or extract a top-level key from a JSON secret with
`$Secret('secret-name', 'key')`.

### Basic usage

Import `$Secret` from `stacktape` and pass it where your config expects a secret. This example injects a Discord bot
token into a [worker service](/resources/compute/worker-service):


Example (TypeScript):

```typescript
import { $Secret, WorkerService, defineConfig, JsBundleImagePackaging } from 'stacktape';
export default defineConfig(() => {
  const bot = new WorkerService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/index.ts'
    }),
    resources: {
      cpu: 0.25,
      memory: 512
    },
    secrets: [{ name: 'DISCORD_BOT_TOKEN', valueFrom: $Secret('discord-bot-token') }]
  });

  return {
    resources: {
      bot
    }
  };
});
```


Your application reads the value from `process.env.DISCORD_BOT_TOKEN`. If `discord-bot-token` does not exist yet,
`stacktape deploy` and `stacktape dev` ask for its value in the terminal and create it. In CI, create the secret first
with [`stacktape secret set`](/cli/secret-set); otherwise the deployment fails and names the missing secret. The
deploying AWS identity needs permission to read the secret.

The worker gets the token through `secrets`, not `environment`, so the value stays out of the task definition. See
[native secret injection](#native-secret-injection-for-containers).

### JSON secrets

When a secret stores a JSON object, pass the key you need as the second argument: `$Secret('secretName', 'keyName')`.
This is useful for database credentials where a single secret holds multiple related fields. The first argument is the
exact secret name, so a name such as `billing.api` works too. Stacktape 3 configurations that write
`$Secret('secretName.keyName')` keep working and read the same secret and key.


Example (TypeScript):

```typescript
import {
  $Secret,
  RelationalDatabase,
  RdsEnginePostgres,
  WebService,
  defineConfig,
  JsBundleImagePackaging
} from 'stacktape';
export default defineConfig(() => {
  const mainDatabase = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('mainDatabase', 'password')
    },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './src/index.ts'
    }),
    resources: { cpu: 0.25, memory: 512 },
    connectTo: [mainDatabase]
  });

  return {
    resources: {
      mainDatabase,
      api
    }
  };
});
```


In this example, `$Secret('mainDatabase', 'password')` reads the `password` key from a JSON secret named `mainDatabase`.
The secret value in AWS Secrets Manager would look like:

```json
{ "password": "my-db-password-here" }
```

You do not need to create this secret yourself. When a database password (`masterUserPassword`, or the password of a
Redis cluster or MongoDB Atlas cluster) references a secret that does not exist, `stacktape deploy` and
`stacktape dev` generate a random value and create the secret. In a terminal, the CLI asks before generating it. In
CI and agent mode, it generates it without asking.

The `api` service reads the database URL from `STP_MAIN_DATABASE_CONNECTION_STRING`. The URL includes the password;
see [who can read a secret](#who-can-read-a-secret).

If the value isn't a JSON object or the key is missing, the deployment fails with an error naming the secret and key.

### Native secret injection for containers

For web services, private services, worker services, multi-container workloads, and Batch jobs, put sensitive
environment variables in `secrets`, not `environment`. Stacktape then gives ECS or AWS Batch the SSM parameter ARN or
Secrets Manager ARN. The container runtime fetches the value immediately before starting the container, so the value
is not stored in the CloudFormation template or task/job definition.


Example (TypeScript):

```typescript
import { $Secret, $SsmParam, WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    environment: { LOG_LEVEL: 'info' },
    secrets: [
      { name: 'API_TOKEN', valueFrom: $SsmParam('/my-app/production/api-token') },
      { name: 'ROTATING_KEY', valueFrom: $Secret('rotating-key', 'value') }
    ]
  });

  return {
    resources: {
      api
    }
  };
});
```


Example (YAML):

```yaml
resources:
  api:
    type: web-service
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./src/server.ts
      resources:
        cpu: 0.25
        memory: 512
      environment:
        - name: LOG_LEVEL
          value: info
      # stp-focus
      secrets:
        - name: API_TOKEN
          valueFrom: $SsmParam('/my-app/production/api-token')
        - name: ROTATING_KEY
          valueFrom: $Secret('rotating-key', 'value')
      # stp-end-focus
```


Every `valueFrom` must be one exact `$SsmParam(...)` or `$Secret(...)` directive. SSM parameters used here must be
`SecureString`. Stacktape grants the container execution role read access only to the referenced parameters and
secrets. If a SecureString or secret uses a customer-managed KMS key, the key policy must allow the execution role to
use `kms:Decrypt`. `iamRoleStatements` don't apply to that role.

Stacktape records the current SSM parameter version as non-sensitive task metadata, so redeploying after a parameter
update creates and rolls out a new task definition. Secrets Manager references are pinned to the current version ID.
In local dev mode, Stacktape resolves the same directives and supplies the resulting environment variables locally.


> **Warning:** Using `$Secret()` or `$SsmParam()` under a container's ordinary `environment` field makes CloudFormation resolve the
value before registering the task definition. Use `secrets` to keep the value out of the task definition and its
Describe APIs.


## How $Secret() resolution works

**At deploy time**, Stacktape reads the secret from AWS Secrets Manager, records its current version ID as a
CloudFormation stack output, and writes a dynamic reference
(`{{resolve:secretsmanager:secretName:SecretString:jsonKey::versionId}}`) into the template. CloudFormation resolves the
value when creating or updating resources, so the value never appears in the template. Container `secrets` are the
exception: the template stores the secret's ARN and version ID, and ECS or AWS Batch fetch the value when the container
starts.

**During local resolution**, including [dev mode](/local-development/dev-mode-overview) (`stacktape dev`) and scripts,
`$Secret()` reads the current value (`AWSCURRENT`) from AWS Secrets Manager, just as `$SsmParam()` reads the current
parameter value. The next local run picks up changes to both whole secrets and JSON keys, even if the deployed stack
still pins an older version.

Commands that connect to deployed databases, such as `stacktape query sql` and `stacktape query redis`, use the secret
version embedded in the deployed connection string so their credentials match the database.

**Version pinning**: Every deployment pins to the secret version current at deploy time. Updating a secret in AWS
Secrets Manager does not change running workloads until you redeploy the stack.

## Who can read a secret

Stacktape stores secrets in AWS Secrets Manager in your AWS account. Anyone whose AWS credentials allow
`secretsmanager:GetSecretValue` on a secret can read it, and `kms:Decrypt` too when the secret uses your own KMS key.
That includes the identity that deploys. `stacktape secret get --show-secrets` prints the value.

What the deployed workload stores depends on the config field you use:

| You use | What the workload stores |
| --- | --- |
| Container `secrets` | A reference. ECS or AWS Batch fetch the value when the container starts. |
| `environment` | The value. Anyone who can view the task definition or function can read it. |
| `connectTo` a database | The connection string with the password, readable the same way as `environment`. |

With `secrets`, the stack's container roles can read only the secrets the stack references. Lambda functions have no
`secrets` field, so a secret in a function always uses `environment`.

In the [Stacktape Console](/stacktape-console/console-overview), Owners, Admins and Developers can view and change
secrets. Viewers can't. If you can access only some projects, you can read the secrets their stacks use. When you view a
value, your browser reads it from AWS with short-lived credentials.

## Retrieving and managing secrets

### View a secret value

[`stacktape secret get --show-secrets`](/cli/secret-get) prints a secret's current value. Without `--show-secrets`, it
prints the secret's name, ARN, and creation date only (`value` is `<<OMITTED>>`).

In the Stacktape Console, click the **view** action (eye icon) next to a secret to reveal its value.

### Update a secret

Run [`stacktape secret set`](/cli/secret-set) with the same name. It asks for the new value and confirms before
overwriting. Because `$Secret()` pins to the version current at deploy time, redeploy every stage that reads the secret
for running workloads to pick up the new value:

```bash cli-check=defaults:region
stacktape secret set production-stripe-key
stacktape deploy --stage production
```

In the Console, click the **edit** action next to a secret to update it.

### Delete a secret

Run [`stacktape secret delete`](/cli/secret-delete), or click the **delete** action next to a secret in the Console.


> **Warning:** Do not delete secrets that are referenced by active stacks. Deleting schedules the secret for deletion, and AWS keeps
it for 30 days. In that time, containers that read it at start can't read it, and the next deployment that references
it restores it. After that, the deployment treats it as missing. Remove the `$Secret()` reference from your config and
redeploy before deleting the secret, or delete the stack first.


## Secrets vs $SsmParam()

`$Secret()` reads from AWS Secrets Manager and `$SsmParam()` reads from AWS Systems Manager Parameter Store.
Outside container `secrets`, `$SsmParam()` emits CloudFormation `ssm-secure` references for `SecureString` parameters
and `ssm` references for standard `String` parameters. In [container `secrets`](#native-secret-injection-for-containers),
it requires a `SecureString` and passes the parameter ARN. Both `$Secret()` and `$SsmParam()` are runtime
[directives](/configuration/directives).


## Feature Comparison

| Feature | $Secret() | $SsmParam() |
| --- | --- | --- |
| Backing store | AWS Secrets Manager | AWS SSM Parameter Store |
| JSON key extraction | yes | Not implemented |
| Encryption | Always encrypted (KMS) | SecureString type uses KMS |
| CF dynamic reference type | secretsmanager | ssm / ssm-secure |
| Version pinning | Pins to VersionId | Pins to Version number |


Use `$Secret()` when you want JSON key extraction, auto-generated database passwords, or AWS Secrets Manager rotation
(redeploy after each rotation). Use a `SecureString` `$SsmParam()` for static secrets when you prefer Parameter Store's
lower storage cost. Use standard `String` parameters for non-sensitive values shared across stacks.

## FAQ

### Can I share secrets across stages?

Yes. Secrets in AWS Secrets Manager are independent of Stacktape stacks. Stacks in the same AWS account and region can
share `$Secret('stripe-key')` if their deploying identities can read it. Include the stage in the secret name when
stages need separate values. For `production`, this reads `production-stripe-key`:


Example (TypeScript):

```typescript
import { $Secret, WebService, defineConfig, JsBundleImagePackaging } from 'stacktape';

export default defineConfig(({ stage }) => {
  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    secrets: [{ name: 'STRIPE_KEY', valueFrom: $Secret(`${stage}-stripe-key`) }]
  });

  return {
    resources: {
      api
    }
  };
});
```


Secrets belong to one AWS account and region. A stage deployed to another account or region needs its own secret with
the same name.

### What happens if a referenced secret does not exist?

In a terminal, `stacktape deploy` and `stacktape dev` list the missing secrets, ask for their values and create them.
Missing database passwords are generated. In CI or agent mode the CLI can't ask, so the deployment fails with the
names of the missing secrets and a hint to create them with [`stacktape secret set`](/cli/secret-set). Database
passwords are generated there too.

### Where can I use $Secret() in my config?

`$Secret()` works in any config property that accepts runtime directives, most commonly workload `secrets` or
`environment` variables and database credentials across [Lambda functions](/resources/compute/lambda-function),
[web services](/resources/compute/web-service), [private services](/resources/compute/private-service),
[worker services](/resources/compute/worker-service), [batch jobs](/resources/compute/batch-job), and
[multi-container workloads](/resources/compute/multi-container-workload). Lambda functions have no `secrets` field, so a
function stores the resolved value in its configuration. See [who can read a secret](#who-can-read-a-secret).

### How much does AWS Secrets Manager cost?

AWS Secrets Manager charges a monthly storage fee per secret and a fee per API call. See the
[AWS Secrets Manager pricing page](https://aws.amazon.com/secrets-manager/pricing/) for current rates.

### Why do my workloads still use the old secret value after I updated it?

`$Secret()` pins to the secret version that was current at deploy time, so updating the value in AWS Secrets Manager
does not affect running workloads on its own. Redeploy the stack to pin to and roll out the new version.

### Can I rotate secrets automatically?

AWS Secrets Manager supports automatic rotation via Lambda functions, but Stacktape does not configure rotation for you.
Set up rotation in the AWS Console, then redeploy your stack after each rotation so workloads move to the new pinned
version.
