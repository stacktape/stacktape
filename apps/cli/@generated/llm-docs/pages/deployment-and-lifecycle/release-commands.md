# Release commands

Set `releaseCommand` on a service, a function, or a server-rendered site to run a command once per deploy before any workload receives the new code. Use it for database migrations.


Example (TypeScript):

```typescript
import {
  defineConfig,
  BuildpackImagePackaging,
  RdsEnginePostgres,
  RelationalDatabase,
  WebService,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const database = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database-password')
    },
    engine: new RdsEnginePostgres({
      version: '17',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    accessibility: {
      accessibilityMode: 'vpc'
    }
  });

  const api = new WebService({
    packaging: new BuildpackImagePackaging({
      sourceDirectoryPath: '.',
      startCommand: 'npm start'
    }),
    resources: {
      cpu: 0.25,
      memory: 512
    },
    connectTo: [database],
    releaseCommand: 'npx prisma migrate deploy'
  });

  return {
    resources: {
      database,
      api
    }
  };
});
```


Stacktape runs the command in a one-off ECS task using the image you are about to deploy, with the service's environment variables, secrets, IAM role, and VPC access, so it reaches a private database with no bastion. The deploy waits for the task and streams its logs. If the command fails, the deploy stops and your running containers keep serving the old code.


> Picture: 1: the CLI starts a one-off task with the new image. 2: the task runs the migration against the database, while api keeps serving with the old code. 3: the task exits with code 0. 4: only then api gets the new code. If the command fails, the deploy stops and api keeps the old code.


## What your commands must allow

- **Backward-compatible schema:** the old code runs against the new schema until rollout finishes. To drop a column, stop reading it in one deploy and remove it in the next.
- **Safe retries:** a failed deploy, or a deploy that fails after the command passes, runs the command again on the next attempt. Standard migration tools already track applied migrations.
- **No automatic undo:** neither a failed deploy nor a [rollback](/deployment-and-lifecycle/rollbacks) reverses the command, and rollbacks never re-run it. Keep your previous code compatible with the current schema.

## Running it only when something changed

By default, the command runs on every deploy that changes the image. Set `runWhenChanged` to run it only when specific files or directories change:


Example (TypeScript):

```typescript
import {
  defineConfig,
  BuildpackImagePackaging,
  RdsEnginePostgres,
  RelationalDatabase,
  WebService,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const database = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database-password')
    },
    engine: new RdsEnginePostgres({
      version: '17',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    }),
    accessibility: {
      accessibilityMode: 'vpc'
    }
  });

  const api = new WebService({
    packaging: new BuildpackImagePackaging({
      sourceDirectoryPath: '.',
      startCommand: 'npm start'
    }),
    resources: {
      cpu: 0.25,
      memory: 512
    },
    connectTo: [database],
    releaseCommand: {
      command: 'npx prisma migrate deploy',
      runWhenChanged: ['prisma/migrations']
    }
  });

  return {
    resources: {
      database,
      api
    }
  };
});
```


When none of those paths change, the deploy skips the command and adds no extra time. Paths are relative to the project root and must exist; use this only when the command depends solely on files in those paths.

The command also runs whenever a CloudFormation deploy changes the service's environment variables or secrets, so a replaced database still gets its schema.

## How it affects deploy time

| Deploy | Added time |
|---|---|
| Command skipped | None |
| Fast deployment, command runs | About 15–30 seconds for task startup, plus command runtime |
| Full deployment, command runs | Same, inside the CloudFormation update |
| Function or site, command runs | Image build, task startup, and command runtime, inside a CloudFormation update |

A code-only deploy stays a [fast deployment](/deployment-and-lifecycle/deploying-stacks) and runs the command before updating any service. With [code swap](/deployment-and-lifecycle/code-swap), the command runs from the new image and the swap follows.

## Options

| Option | Default | Description |
|---|---|---|
| `command` | | Shell command run via `/bin/sh -c` in place of the image's entry point. Images without a shell can't run release commands; call the entry point explicitly if needed. |
| `runWhenChanged` | | Files or directories that decide whether the command runs. |
| `timeout` | `3300` | Whole seconds allowed (`1`–`3300`). After that, the task stops and the deploy fails. |
| `container` | Main container | Essential container to run in. Required for a [multi-container workload](/resources/compute/multi-container-workload) with multiple containers; not allowed on a function or site. |

Containers that the chosen container depends on start too, but only the chosen container decides when the task ends. Load balancers, health checks, and scaling don't apply to the task.

## Several commands

Each workload can define its own release command. They run one at a time in the order resources appear in your config, and all container services and functions wait until every command finishes. If a release command references another workload (for example via an environment variable), that workload must exist first and can receive new code before the command finishes. Stacktape prints a warning naming it.

## Functions and server-rendered sites

[Lambda functions](/resources/compute/lambda-function) and server-rendered sites (such as [`nextjs-web`](/resources/frontend/nextjs)) support `releaseCommand` too. Because their bundles don't include migration tools, Stacktape builds a container image of the whole project and runs the command from the project root in a one-off ECS task inside the stack's VPC, with the resource's environment variables and `connectTo` permissions.


Example (TypeScript):

```typescript
import {
  defineConfig,
  JsBundleLambdaPackaging,
  LambdaFunction,
  RdsEnginePostgres,
  RelationalDatabase,
  $Secret
} from 'stacktape';

export default defineConfig(() => {
  const database = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database-password')
    },
    engine: new RdsEnginePostgres({
      version: '17',
      primaryInstance: {
        instanceSize: 'db.t4g.micro'
      }
    })
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: 'src/api.ts'
    }),
    connectTo: [database],
    releaseCommand: {
      command: 'npx prisma migrate deploy',
      runWhenChanged: ['prisma/migrations']
    }
  });

  return {
    resources: {
      database,
      api
    }
  };
});
```


Three differences from container services:

- **Requires Docker** on the deploying machine whenever the command runs. Set `runWhenChanged` so unrelated edits don't rebuild the image and re-run the command. (Without Docker, use an [`afterDeploy` hook](/configuration/hooks-and-scripts) instead.)
- **Uses a CloudFormation update** when the command runs. Deploys that skip it stay fast deployments.
- **Task sizing is fixed at 1 vCPU and 2 GB memory**, regardless of the function's memory. Nothing runs between deploys, so you pay only for the seconds the task runs.

## `js-bundle` services

A `js-bundle` container image holds only bundled code, not migration tools or SQL files. Stacktape builds a second image of the whole project only when the release command is due, keeping ordinary code deploys fast. Set `runWhenChanged` so normal code edits skip that second image build.

## Skipping and interrupting

- **Skip for one deploy:** pass `--skip-release-command` (for example, when you ran the migration manually or are deploying a fix for the command). The next deploy without the flag runs it.
- **Canceling mid-run:** the ECS task keeps running so a migration isn't cut off halfway. The next deploy prints the task ID and waits for it to finish (up to `timeout`) before running the command again or changing resources.

## Logs

- **In the Console:** open **Projects → `<project>` → `<stage>` → `<resource>` → Logs** and choose `release-command` in the log source picker.
- **In the terminal:** output streams during the deploy prefixed with the resource name, and is stored in the resource's `stp-release` CloudWatch log group (even if the resource's own logging is disabled).

## When to use something else

Use an [`afterDeploy` hook](/deployment-and-lifecycle/deployment-scripts-and-hooks) when the command needs the new code to be live first (such as seeding through your API or warming a cache). Hooks run on your machine or CI runner after the deploy finishes; a failed hook fails the CLI command without rolling back the stack.
