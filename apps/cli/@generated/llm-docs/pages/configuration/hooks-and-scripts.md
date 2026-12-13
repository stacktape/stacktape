# Hooks and Scripts

Scripts are named tasks defined in your Stacktape config (builds, data seeding, exports, cleanup). You can run them on demand with [`stacktape script run`](/cli/script-run) or attach them to lifecycle hooks so they run automatically around `deploy`, `delete`, and `dev`.

## Scripts

Define scripts in the top-level `scripts` section. Local scripts can run shell commands (`executeCommand` / `executeCommands`) or JS, TS, and Python files (`executeScript` / `executeScripts`); bastion scripts run shell commands (`executeCommand` / `executeCommands`). Use [`connectTo`](/configuration/connecting-resources) to inject connection details for deployed resources as `STP_*` environment variables.

| Type | Runs on | Best for |
|------|---------|----------|
| `local-script` | Your machine or CI runner | Builds, seeding, linting, tasks against public endpoints |
| `local-script-with-bastion-tunneling` | Your machine, tunneled through a [bastion host](/resources/security/bastion-host) | Running local CLI tools (`prisma`, `psql`, `redis-cli`) against VPC-only resources |
| `bastion-script` | The bastion EC2 instance in your VPC | Shell commands directly inside the VPC without local tool requirements |

Start with `local-script`. Switch to `local-script-with-bastion-tunneling` when the target database or Redis has no public endpoint, or `bastion-script` when you want commands to run directly inside the VPC.

### Local script

A local script runs wherever you run the Stacktape CLI, such as your laptop or a CI runner.


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, Bucket, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [uploads]
  });

  return {
    resources: { api, uploads },
    scripts: {
      seedBucket: {
        type: 'local-script',
        properties: {
          executeCommand: 'node scripts/seed-data.js',
          connectTo: ['uploads']
        }
      },
      buildFrontend: {
        type: 'local-script',
        properties: {
          executeCommand: 'npm run build',
          cwd: './frontend'
        }
      }
    }
  };
});
```


`seedBucket` gets `STP_UPLOADS_NAME` and `STP_UPLOADS_ARN` from `connectTo` (see [connecting resources](/configuration/connecting-resources)), and `buildFrontend` runs inside `./frontend` via `cwd`. A local script's `stdioMode` controls its terminal: `capture` (the default) shows its output in Stacktape's progress output, `inherit` hands it the terminal, including input, for interactive programs, and `ignore` discards its output. In captured output and in a failed script's error, Stacktape replaces the secret values it injected into the script, from `$Secret`, `$SsmParam` or the secret parameters of `connectTo` resources, with `[redacted]`.

### Local script with bastion tunneling

When a database or Redis cache is VPC-only, `local-script-with-bastion-tunneling` runs locally and opens SSM port-forwarding tunnels through a [bastion host](/resources/security/bastion-host). Stacktape rewrites the injected `connectTo` endpoints to point at the local tunnel ports so tools like Prisma, `psql`, and `redis-cli` work unchanged.


Example (TypeScript):

```typescript
import { defineConfig, Redis, Bastion } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: "$Secret('redis', 'password')",
    engine: { type: 'valkey-serverless' }
  });
  const bastion = new Bastion({});

  return {
    resources: { cache, bastion },
    scripts: {
      warmCache: {
        type: 'local-script-with-bastion-tunneling',
        properties: {
          bastionResource: 'bastion',
          executeCommand: 'node scripts/warm-cache.js',
          connectTo: ['cache']
        }
      }
    }
  };
});
```


### Bastion script

AWS Systems Manager runs the commands on the bastion EC2 instance inside your VPC. Stacktape reads the output from CloudWatch Logs and prints it in your terminal. Use it when you need direct VPC access without installing tools on the machine running the CLI.


Example (TypeScript):

```typescript
import { defineConfig, Redis, Bastion } from 'stacktape';
export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: "$Secret('redis', 'password')",
    engine: { type: 'valkey-serverless' }
  });
  const bastion = new Bastion({});

  return {
    resources: { cache, bastion },
    scripts: {
      checkRedis: {
        type: 'bastion-script',
        properties: {
          bastionResource: 'bastion',
          executeCommands: [
            'yum install -y redis6 2>/dev/null || yum install -y redis',
            'redis-cli --tls -h $STP_CACHE_HOST -p $STP_CACHE_PORT PING'
          ],
          connectTo: ['cache']
        }
      }
    }
  };
});
```


Any tool your command needs must be available on the bastion instance (as with `yum install` above); otherwise use `local-script-with-bastion-tunneling` to keep your local toolchain.

## Running scripts manually

Run any defined script on demand with [`stacktape script run`](/cli/script-run):

```bash
stacktape script run seedBucket --stage dev
```

## Hooks

Define `hooks` at the top level of your config to run scripts from `scripts` automatically before or after Stacktape commands:


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  HostingBucket,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    })
  });

  const website = new HostingBucket({
    uploadDirectoryPath: './frontend/dist'
  });

  return {
    resources: { api, website },
    scripts: {
      buildFrontend: {
        type: 'local-script',
        properties: {
          executeCommand: 'npm run build',
          cwd: './frontend'
        }
      },
      openDocs: {
        type: 'local-script',
        properties: {
          executeCommand: 'open https://my-app.example.com'
        }
      }
    },
    hooks: {
      beforeDeploy: [{ scriptName: 'buildFrontend' }],
      afterDeploy: [{ scriptName: 'openDocs', skipOnCI: true }]
    }
  };
});
```


`buildFrontend` runs before every deploy so `./frontend/dist` is ready for the [hosting bucket](/resources/frontend/static-hosting). `openDocs` runs locally after deploy and skips in CI via `skipOnCI` (`open` is macOS-specific; use `xdg-open` on Linux or `start` on Windows).

To run database migrations, use a [release command](/deployment-and-lifecycle/release-commands) rather than a hook: it runs inside the VPC before any workload gets the new code, and a failure stops the deploy. An `afterDeploy` hook runs after the new code is live, so its failure fails the command but does not undo the deployment.

### Lifecycle events

| Hook | When it fires | Common use |
|------|------|------|
| `beforeDeploy` | Before deployment starts | Builds, linting, tests, asset preparation |
| `afterDeploy` | After deployment completes | Seeding, cache warming, notifications |
| `beforeDelete` | Before stack deletion | Data exports, backups |
| `afterDelete` | After stack deletion | External cleanup, notifications |
| `beforeDev` | Before dev mode starts | Dependency installation, local setup |
| `afterDev` | After dev mode exits | Cleanup |

[`stacktape bucket sync`](/cli/bucket-sync) skips `beforeBucketSync` and `afterBucketSync` even if you define them. Run any preparation or cleanup scripts separately.

`stacktape delete` runs `beforeDelete` and `afterDelete` only when it loads your config. If it can't find the file in the working directory, pass `--config`. See the [`delete` CLI reference](/cli/delete).

### When a hook fails

A failed hook stops the command with an error, and the hooks listed after it don't run. A `beforeDeploy` failure stops the stack update. Stacktape may already have created missing secrets or SSM parameters.

An `afterDeploy` hook runs after the deployment finished. When it fails, the stack stays deployed on the new version and nothing is rolled back, but `stacktape deploy` exits with an error, so a CI job fails. Fix the problem and run the script again with [`stacktape script run`](/cli/script-run).

In the Console, Slack and email, the deploy is still reported as succeeded, because the new version is live. Everyone who is notified about failed deploys also gets a "Deployed, but a hook failed" message that names the hook.

Set `onFailure: continue` on a hook whose failure should not fail the command, such as a notification. The failure is then printed as a warning:

```yaml
hooks:
  afterDeploy:
    - scriptName: migrate
    - scriptName: notifyTeam
      onFailure: continue
```

A hook cannot roll a deployment back. To keep the old version when a check fails, run the check where it can stop the rollout: a [release command](/deployment-and-lifecycle/release-commands) runs before any workload gets the new code, and a [deployment script](/resources/advanced/deployment-scripts) with `deploymentConfig.autoRollback: true` rolls back the infrastructure changes of its deploy.

### Conditional execution

Control whether a hook runs locally or in CI with `skipOnCI` and `skipOnLocal`:

- **`skipOnCI: true`:** Skips the hook in CI/CD environments (for example, opening a local browser).
- **`skipOnLocal: true`:** Skips the hook locally and runs it only in CI/CD (for example, uploading reports or posting deploy notifications).

## Environment variables in scripts

Configure script environment variables inside `properties`:

- **`connectTo`:** Injects `STP_*` connection variables for each listed resource (see [connecting resources](/configuration/connecting-resources)).
- **`environment`:** Sets explicit variables. Values support [directives](/configuration/directives) such as `$Secret()`, `$SsmParam()`, `$ResourceParam()`, and `$Var()`.
- **`assumeRoleOfResource`:** Injects temporary AWS credentials (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`) for a deployed resource's IAM role. The target resource must already be deployed. AWS SDKs and the AWS CLI can use these credentials automatically.

Local scripts also receive `AWS_REGION` and `AWS_DEFAULT_REGION` set to the command's region (values in `environment` override them). Scripts triggered by hooks also receive `STP_HOOK_TYPE` (`before` or `after`), `STP_HOOK_TRIGGER` (for example `afterDeploy`), and `STP_COMMAND`.

## Deployment scripts

[Deployment scripts](/resources/advanced/deployment-scripts) run as Lambda functions in your stack. Set `joinDefaultVpc: true` to reach VPC-only resources. If an `after:deploy` script fails with `deploymentConfig.autoRollback: true`, CloudFormation rolls back the stack update. That won't undo data the script has written.

## FAQ

### How do I run a database migration on deploy?

Set [`releaseCommand`](/deployment-and-lifecycle/release-commands) on a container service, a function or a server-rendered site. It runs inside the VPC before any workload gets the new code. On a function or site it builds an image of the project, which needs Docker on the machine that deploys.

Without Docker, define a `local-script` (or `local-script-with-bastion-tunneling` for a VPC-only database) that runs your migration tool with `connectTo` pointing at the database, and attach it to `afterDeploy`.

### Can I run multiple scripts in a single hook?

Yes. Each hook accepts an array of script entries and runs them in order.

### What happens if my afterDeploy hook fails?

The stack stays deployed on the new version, and `stacktape deploy` exits with an error, so a CI job fails. Hooks listed after the failed one don't run. Fix the problem and run the script again with [`stacktape script run`](/cli/script-run). To let a hook fail without failing the deploy, set `onFailure: continue` on it. See [When a hook fails](#when-a-hook-fails).

### When should I use hooks vs deployment scripts?

Use hooks with local scripts when you need local tools (`npm`, Prisma CLI, `psql`) or local filesystem access. Use [deployment scripts](/resources/advanced/deployment-scripts) with `joinDefaultVpc: true` to run in your VPC without a bastion.

### How do I run a script against a private (VPC-only) database?

Add a [bastion host](/resources/security/bastion-host) to your config and use `local-script-with-bastion-tunneling` when you want local CLI tools (`prisma`, `psql`). Use `bastion-script` if you only need shell commands running directly on the bastion instance.
