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
import { defineConfig, LambdaFunction, Bucket, JsBundleLambdaPackaging, LocalScript } from 'stacktape';

export default defineConfig(() => {
  const uploads = new Bucket({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [uploads]
  });
  const seedBucket = new LocalScript({
    executeCommand: 'node scripts/seed-data.js',
    connectTo: [uploads]
  });

  const buildFrontend = new LocalScript({
    executeCommand: 'npm run build',
    cwd: './frontend'
  });

  return {
    resources: {
      api,
      uploads
    },
    scripts: {
      seedBucket,
      buildFrontend
    }
  };
});
```


- `connectTo` injects `STP_UPLOADS_NAME` and `STP_UPLOADS_ARN` into `seedBucket` (see [connecting resources](/configuration/connecting-resources)), and `cwd` runs `buildFrontend` inside `./frontend`.
- `stdioMode` controls terminal I/O: `capture` (default) displays output in Stacktape's progress view, `inherit` attaches the terminal for interactive prompts, and `ignore` discards output.
- In captured output and failed-script errors, Stacktape redacts secret values injected via `$Secret`, `$SsmParam`, or secret `connectTo` parameters as `[redacted]`.

### Local script with bastion tunneling

When a database or Redis cache is VPC-only, `local-script-with-bastion-tunneling` runs locally and opens SSM port-forwarding tunnels through a [bastion host](/resources/security/bastion-host). Stacktape rewrites the injected `connectTo` endpoints to point at the local tunnel ports so tools like Prisma, `psql`, and `redis-cli` work unchanged.


Example (TypeScript):

```typescript
import {
  defineConfig,
  Redis,
  Bastion,
  LocalScriptWithBastionTunneling,
  ValkeyServerlessEngine,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyServerlessEngine({})
  });
  const bastion = new Bastion({});
  const warmCache = new LocalScriptWithBastionTunneling({
    bastionResource: bastion,
    executeCommand: 'node scripts/warm-cache.js',
    connectTo: [cache]
  });

  return {
    resources: {
      cache,
      bastion
    },
    scripts: {
      warmCache
    }
  };
});
```


### Bastion script

AWS Systems Manager runs the commands on the bastion EC2 instance inside your VPC. Stacktape reads the output from CloudWatch Logs and prints it in your terminal. Use it when you need direct VPC access without installing tools on the machine running the CLI.


Example (TypeScript):

```typescript
import {
  defineConfig,
  Redis,
  Bastion,
  BastionScript,
  ValkeyServerlessEngine,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: new ValkeyServerlessEngine({})
  });
  const bastion = new Bastion({});
  const checkRedis = new BastionScript({
    bastionResource: bastion,
    executeCommands: [
      'yum install -y redis6 2>/dev/null || yum install -y redis',
      'redis-cli --tls -h $STP_CACHE_HOST -p $STP_CACHE_PORT PING'
    ],
    connectTo: [cache]
  });

  return {
    resources: {
      cache,
      bastion
    },
    scripts: {
      checkRedis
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
  JsBundleLambdaPackaging,
  LocalScript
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
  const buildFrontend = new LocalScript({
    executeCommand: 'npm run build',
    cwd: './frontend'
  });

  const openDocs = new LocalScript({
    executeCommand: 'open https://my-app.example.com'
  });

  return {
    resources: {
      api,
      website
    },
    scripts: {
      buildFrontend,
      openDocs
    },
    hooks: {
      beforeDeploy: [{ scriptName: buildFrontend }],
      afterDeploy: [{ scriptName: openDocs, skipOnCI: true }]
    }
  };
});
```


`buildFrontend` runs before every deploy so `./frontend/dist` is ready for the [hosting bucket](/resources/frontend/static-hosting). `openDocs` runs locally after deploy and skips in CI via `skipOnCI` (`open` is macOS-specific; use `xdg-open` on Linux or `start` on Windows).

To run database migrations, use a [release command](/deployment-and-lifecycle/release-commands) rather than a hook: it runs inside the VPC before any workload gets the new code, and a failure stops the deploy. An `afterDeploy` hook runs after the new code is live, so its failure fails the command but does not undo the deployment.

Pick by when the code has to run, and by what its failure should stop:


> Picture: For code that must run before anything is built, use a beforeDeploy hook. For code that must run before the new version does, such as a migration, use a release command. If its failure should fail the CloudFormation deploy, use an after:deploy deployment script. For code that runs after every deploy, use an afterDeploy hook. Otherwise run the script yourself with stacktape script run.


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

A failed hook stops the command with an error and skips any remaining hooks in that list ([the order of a deploy](/deployment-and-lifecycle/deployment-scripts-and-hooks) shows what has already run by then):

- **`beforeDeploy` failure:** stops the stack update before CloudFormation runs (Stacktape may already have created missing secrets or SSM parameters).
- **`afterDeploy` failure:** the new version stays live and nothing rolls back, while `stacktape deploy` exits non-zero so CI fails. The Console, Slack, and email still mark the deploy as succeeded and send a "Deployed, but a hook failed" alert naming the hook. Fix the issue and re-run the script with [`stacktape script run`](/cli/script-run).

Set `onFailure: continue` on non-blocking hooks (such as notifications) to print a warning instead of failing the command:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging, LocalScript } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' })
  });

  const migrate = new LocalScript({ executeCommand: 'npm run migrate' });
  const notifyTeam = new LocalScript({ executeCommand: 'npm run notify' });

  return {
    resources: {
      api
    },
    scripts: { migrate, notifyTeam },
    hooks: {
      afterDeploy: [
        { scriptName: migrate },
        { scriptName: notifyTeam, onFailure: 'continue' }
      ]
    }
  };
});
```


Hooks cannot roll a deployment back. To block or reverse a rollout on failure, use a [release command](/deployment-and-lifecycle/release-commands) (runs before workloads get the new code) or a [deployment script](/resources/advanced/deployment-scripts) with `deploymentConfig.autoRollback: true`.

### Conditional execution

Control whether a hook runs locally or in CI with `skipOnCI` and `skipOnLocal`:

- **`skipOnCI: true`:** Skips the hook in CI/CD environments (for example, opening a local browser).
- **`skipOnLocal: true`:** Skips the hook locally and runs it only in CI/CD (for example, uploading reports or posting deploy notifications).

## Environment variables in scripts

Pass these options to the script constructor in TypeScript or put them under `properties` in YAML.

- **`connectTo`:** Injects `STP_*` connection variables for each listed resource (see [connecting resources](/configuration/connecting-resources)).
- **`environment`:** Sets explicit variables. Values support [directives](/configuration/directives) such as `$Secret()`, `$SsmParam()`, `$ResourceParam()`, and `$Var()`.
- **`assumeRoleOfResource`:** Injects temporary AWS credentials (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`) for a deployed resource's IAM role. The target resource must already be deployed. AWS SDKs and the AWS CLI can use these credentials automatically.

Local scripts also receive `AWS_REGION` and `AWS_DEFAULT_REGION` set to the command's region (values in `environment` override them). Scripts triggered by hooks also receive `STP_HOOK_TYPE` (`before` or `after`), `STP_HOOK_TRIGGER` (for example `afterDeploy`), and `STP_COMMAND`.

## Deployment scripts

[Deployment scripts](/resources/advanced/deployment-scripts) run as Lambda functions in your stack. Set `joinDefaultVpc: true` to reach VPC-only resources. If an `after:deploy` script fails with `deploymentConfig.autoRollback: true`, CloudFormation rolls back the stack update. That won't undo data the script has written.

## FAQ

### How do I run a database migration on deploy?

Set [`releaseCommand`](/deployment-and-lifecycle/release-commands) on a container service, Lambda function, or SSR site so it runs inside the VPC before workloads get new code (on functions and sites, this builds a container image and needs Docker). Without Docker, run your migration tool in a `local-script` (or `local-script-with-bastion-tunneling` for a VPC-only database) attached to `afterDeploy`.

### What happens if my afterDeploy hook fails?

The new version stays deployed and `stacktape deploy` exits with an error so CI fails; later hooks in the list are skipped. Fix the issue and re-run with [`stacktape script run`](/cli/script-run), or set `onFailure: continue` on non-blocking hooks.

### When should I use hooks vs deployment scripts?

Use hooks with local scripts when you need local tools (`npm`, Prisma CLI, `psql`) or local files. Use [deployment scripts](/resources/advanced/deployment-scripts) with `joinDefaultVpc: true` to run directly inside your VPC without a bastion or to trigger `autoRollback` on failure.
