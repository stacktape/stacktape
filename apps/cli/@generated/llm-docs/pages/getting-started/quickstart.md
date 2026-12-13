# Quickstart

Run `npx stacktape init` in your app folder to see the AWS setup Stacktape proposes and its estimated monthly cost before anything deploys. No Stacktape account or AWS credentials are needed to review the proposal. Deploying is optional and creates billable resources in your own AWS account.

## Run `init` in your app

From your project's root directory, run the command for your package manager or operating system. If you'd like to try a sample app, [start with the Hono example](#start-from-a-starter-instead).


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


On a desktop, the CLI opens a local wizard in your browser. If it doesn't open, follow the link in your terminal. In CI or on Linux without a display, the CLI uses terminal-only setup. Keep the terminal open. The wizard stops after 30 minutes idle or when you press `Ctrl+C`. Neither undoes changes in AWS.

For terminal-only setup, `npx stacktape init --headless` analyzes your app and writes a config without deploying. To give a coding agent access to the CLI, see [MCP setup](/using-with-ai/mcp-server-setup).

## Walk through the wizard

### 1. Analyze

Check the folder and pick an analyzer. Claude Code and Codex can send the files they read to their model provider under your plan. Choose **Stacktape, without AI** to keep the scan local. Click **Analyze my project**.

Stacktape looks at files such as package manifests, Dockerfiles and existing deployment configs. It uses those files to propose resources without changing your running app or migrating data.

### 2. Review

On **Review**, compare the architecture diagram with your app. You can edit the config, switch from YAML to TypeScript and inspect the CloudFormation template.


> Screenshot: The setup wizard's Review step for an Express app: a Postgres database, the Express service and a database access server with their monthly prices, choices for database access and sleeping, the architecture diagram, and an estimate of $64 a month plus usage Caption: Review for an Express app with Postgres: prices per resource, choices for this app, the diagram and the monthly total.


The CLI estimates monthly costs locally using bundled AWS prices. It separates fixed costs from usage charges. Try changing the region or database size to see the config and estimate update. Your actual bill depends on usage.

Click **Save and continue** to write `stacktape.yml` or `stacktape.ts` with `projectName` and `region` set. If `init` finds an existing config, it keeps it and writes `stacktape.generated.yml` or `stacktape.generated.ts`, replacing any previous generated copy. You can stop here if you only want the config.

### 3. Deploy (optional)

The default stage is `dev`. For a project named `my-app`, that gives you the stack `my-app-dev`. Use **Connect AWS** if you need to [set up credentials](/getting-started/aws-credentials).

Check the account, profile, region and stack under **Where it deploys**. The wizard checks the target automatically. If you see **Update dev**, a stack already exists. Choose a new stage if you want a separate test.

Review the secrets and migration prompts. **Deploy to dev** or **Update dev** can save secrets and start creating billable resources on the first click. To run the command yourself, choose **Deploy from your terminal instead**.

### 4. Live

On **Live**, open your app’s URL if it has one and [verify the result](#verify-your-app). The wizard also shows the cost estimate, duration and commands to redeploy or delete the stage.

## Start from a starter instead

To try a working app without pointing `init` at your repo, scaffold a starter in the terminal (starter commands skip the browser wizard). Pick a new or empty folder: confirming a non-empty folder deletes all files in it, including hidden files.

The `hono-api` starter creates an HTTP API Gateway (`apiGateway`) and one 512 MB Lambda function (`api`), with no database or secrets to set up:

```bash
npx stacktape init --starter-id hono-api --initialize-project-to hello-hono --config-format typescript
cd hello-hono
npm install
```

Run `npx stacktape init --starter-project` for an interactive list, or browse [Starter projects](/getting-started/starter-projects).

## Deploy from your terminal

For your own app, run any install command the CLI prints, then copy the wizard's deploy command. Keep `--config` if it points to a generated copy. Without it, the CLI picks up your original config.

If `stacktape.yml` or `stacktape.ts` declares the project and region and you've selected the right AWS credentials, you can run:

```bash cli-check=defaults:region
npx stacktape deploy --stage dev
```

For the Hono starter, use the command below. Replace `my-dev-account` with [your AWS profile](/getting-started/aws-credentials). Check that `hono-api-dev` is a new stack in that account and region, or choose another project name throughout. AWS can start billing once you deploy.

```bash
npx stacktape deploy --project hono-api --stage dev --region eu-west-1 --profile my-dev-account
```

Look for `DEPLOYMENT SUCCESSFUL` and, for Hono, `apiGateway URL`. You can ignore the suggestion to [connect the Console](/cli/connect) and do it later without redeploying.

## Verify your app

Open the printed URL. For `hono-api`, `GET /` returns `{"message":"Hello from Hono on AWS Lambda!"}` and `GET /posts` returns two sample posts. To read the Lambda function’s [logs](/cli/logs), run the following command. For your own worker or service, substitute its resource name and deployment settings.

```bash
npx stacktape logs api --project hono-api --stage dev --region eu-west-1 --profile my-dev-account
```

A failed first deploy can leave a `CREATE_FAILED` stack with billable resources. If deployment fails or you lose the connection, check the stack events in CloudFormation in your target region. Fix the error and redeploy, or delete the test stage.

## Delete the test stage

[Deleting a stage](/cli/delete) can permanently destroy its data. Back up anything you need first. For your own app, use the delete command on **Live**. For Hono, check the profile, region, project and stage match the deploy before running:

```bash
npx stacktape delete --project hono-api --stage dev --region eu-west-1 --profile my-dev-account
```

Check for separately saved secrets, retained resources and shared networks. They can still incur charges. See [Destroying stacks](/deployment-and-lifecycle/destroying-stacks).

Next, read [How Stacktape works](/getting-started/how-stacktape-works), or jump to [AWS credentials](/getting-started/aws-credentials) if you still need to configure AWS access.
