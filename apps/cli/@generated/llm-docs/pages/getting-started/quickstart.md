# Quickstart

Run `npx stacktape init` in your app folder to see the AWS setup Stacktape proposes and its estimated monthly cost before anything deploys. No Stacktape account or AWS credentials are needed to review the proposal.

## Run `init` in your app

From your project's root directory, run the command for your package manager or operating system. To try a sample app, [start with the Hono example](#try-a-sample-app-instead).


Example (npm):

```bash
npx stacktape init
```


Example (pnpm):

```bash
pnpm dlx stacktape init
```


Example (bun):

```bash
bunx stacktape init
```


Example (uv):

```bash
uvx stacktape init
```


Example (macOS):

```bash
curl -fsSL https://installs.stacktape.com/macos.sh | sh -s -- init
```


Example (Linux):

```bash
curl -fsSL https://installs.stacktape.com/linux.sh | sh -s -- init
```


Example (Windows):

```powershell
iex "& { $(irm https://installs.stacktape.com/windows.ps1) } init"
```


On a desktop, the CLI opens a local wizard in your browser (if it doesn't open, follow the link in your terminal). In CI or on Linux without a display, the CLI uses terminal-only setup. Keep the terminal open while using the wizard. It stops when you press `Ctrl+C` or after 30 minutes idle with no page connected.

For terminal-only setup, `npx stacktape init --headless` analyzes your app and writes a config without deploying. To give a coding agent access to the CLI, see [MCP setup](/using-with-ai/mcp-server-setup).

## Walk through the wizard

### 1. Analyze

Check the folder and pick an analyzer. Claude Code and Codex can send the files they read to their model provider under your plan. Choose **Stacktape, without AI** to keep the scan local. Click **Analyze my project**.

Stacktape looks at files such as package manifests, Dockerfiles and existing deployment configs. It uses those files to propose resources without changing your running app or migrating data.

### 2. Review

On **Review**, compare the architecture diagram with your app. You can edit the config, switch from YAML to TypeScript and inspect the CloudFormation template.


> Screenshot: The setup wizard's Review step for an Express app: a Postgres database, the Express service and a database access server with their monthly prices, choices for database access and sleeping, the architecture diagram, and an estimate of $64 a month plus usage Caption: Review for an Express app with Postgres: prices per resource, choices for this app, the diagram and the monthly total.


The CLI estimates monthly costs locally using bundled AWS prices. It separates fixed costs from usage charges. Try changing the region or database size to see the config and estimate update. Your actual bill depends on usage.

Click **Save and continue** to write `stacktape.yml` or `stacktape.ts` with `projectName` and `region` set. If `init` detects an existing config, it writes a [separate generated file](/getting-started/configure-your-stack#what-init-wrote). You can stop here if you only want the config.

### 3. Deploy (optional)

The default stage is `dev`. For a project named `my-app`, that gives you the stack `my-app-dev`. Use **Connect AWS** if you need to [set up credentials](/getting-started/aws-credentials).

Check the account, profile, region and stack under **Where it deploys**. The wizard checks the target automatically. If you see **Update dev**, a stack already exists. Choose a new stage if you want a separate test.

Review the secrets and migration prompts. The first click on **Deploy to dev** or **Update dev** can save secrets and create or update billable resources in your AWS account. Stopping the wizard won’t undo changes in AWS. To run the command yourself, choose **Deploy from your terminal instead**.

### 4. Live

On **Live**, open your app's URL if it has one and [verify the result](#verify-your-app). The wizard also shows the cost estimate, duration and commands to redeploy or delete the stage.

## Deploy from your terminal

Run any install command the CLI printed, then copy the wizard’s deploy command. Keep `--config` if it points to a generated copy. Without it, the CLI reads your original config.

This shorter command works when the auto-detected config declares `projectName` and `region` and your default AWS credentials are active.

```bash cli-check=defaults:region
npx stacktape deploy --stage dev
```

Pass `--profile <name>` to pick another [AWS profile](/getting-started/aws-credentials). Use the same stage, profile and config for logs and deletion.

Look for `DEPLOYMENT SUCCESSFUL` and any resource URLs. You can ignore the suggestion to [connect the Console](/cli/connect) and do it later without redeploying.

## Verify your app

If your app has a URL, open it from **Live** or the terminal. To read [CloudWatch logs](/cli/logs) for a service or function, pass its resource name from your config (for example, `api`):

```bash cli-check=defaults:region
npx stacktape logs api --stage dev
```

A failed first deploy can leave a `CREATE_FAILED` stack with billable resources. If deployment fails or you lose the connection, check the stack events in CloudFormation in your target region. Fix the error and redeploy, or delete the failed stack.

## Delete the test stage

[Deleting a stage](/cli/delete) can permanently destroy its data, so back up anything you need first. Run the delete command from **Live**, or check that the account, project, region, stage and config match your deploy before running the terminal command.

```bash cli-check=defaults:region
npx stacktape delete --stage dev
```

Check for separately saved secrets, retained resources and shared networks that can stay behind and keep billing. See [Destroying stacks](/deployment-and-lifecycle/destroying-stacks).

## Try a sample app instead

The `hono-api` starter skips the browser wizard. Use a new or empty `hello-hono` folder. Confirming **Delete all files and continue?** removes everything in it, including hidden files.

```bash
npx stacktape init --starter-id hono-api --initialize-project-to hello-hono --config-format typescript
cd hello-hono
npm install
```

The starter deploys an HTTP API Gateway (`apiGateway`) and one 512 MB Lambda function (`api`) with no database or secrets to set up. AWS charges can apply. Check that `hono-api-dev` is a new stack in the target account and region. If it already exists, change `--project` throughout. Add `--profile <name>` to all three AWS commands if you use a named profile.

```bash
npx stacktape deploy --project hono-api --stage dev --region eu-west-1
```

Open the printed `apiGateway` URL. `GET /` returns `{"message":"Hello from Hono on AWS Lambda!"}` and `GET /posts` returns two sample posts. Inspect the logs, then press `Ctrl+C` to stop following them.

```bash
npx stacktape logs api --project hono-api --stage dev --region eu-west-1
```

Check that the profile, region, project and stage match your deploy before deleting the test stack.

```bash
npx stacktape delete --project hono-api --stage dev --region eu-west-1
```

Run `npx stacktape init --starter-project` for an interactive list, or browse [Starter projects](/getting-started/starter-projects).

Next, read [How Stacktape works](/getting-started/how-stacktape-works), or jump to [AWS credentials](/getting-started/aws-credentials) if you still need to configure AWS access.
