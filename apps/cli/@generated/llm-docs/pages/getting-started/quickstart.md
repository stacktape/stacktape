# Quickstart

Connect your AWS account in the Stacktape Console, generate a config with `npx stacktape init`, and deploy your first stage in a few minutes. Want to deploy without a Stacktape account? See [Without a Stacktape account](/without-an-account/overview).

## Sign up and connect your AWS account

1. Create an account at [console.stacktape.com](https://console.stacktape.com). The Console is free up to $200 a month of managed AWS spend.
2. Open **Configuration → AWS accounts** (or **Connect one** on the empty **Projects** page).
3. Enter an **Account name** your team recognizes (for example, `acme-aws`) and click **Open AWS CloudFormation**.
4. AWS CloudFormation opens prefilled in a new tab in `eu-west-1`. Check the box allowing CloudFormation to create IAM resources, then click **Create stack**.
5. Return to the Console. Setup takes about a minute, and the status switches to **Connected**. Your projects can now deploy to this AWS account in any supported region.


## Sign in to the CLI

The CLI does not share your browser session with the Console. Sign in once from your terminal:

```bash
npx stacktape login
```

Choose **Sign in with the browser (Recommended)** (or **Enter API key manually**). Your browser opens the Console's approval page with a verification code. Approve it and select your organization if you belong to more than one. The CLI saves an API key on your machine for future commands.

When your organization has one connected AWS account, `stacktape deploy` and other CLI commands pick it automatically and request temporary credentials through the cross-account IAM role — no local AWS keys are needed. If you have multiple connected accounts, pass `--aws-account <name>` (matching the name from step 1) or save a default with [`npx stacktape defaults set`](/cli/defaults-configure).

## Run `init` in your app

From your project's root directory, run the command for your package manager or operating system. To try a sample app instead, jump to [Try a sample app instead](#try-a-sample-app-instead).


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


If your organization has multiple connected AWS accounts, pass `--aws-account <name>` so the commands `init` prints target that account.

On a desktop, `init` opens a local setup wizard in your browser (keep the terminal open; it stops when you press `Ctrl+C` or after 30 minutes idle). For terminal-only config generation, run `npx stacktape init --headless`.

### Analyze and review

1. Pick an analyzer — Claude Code, Codex (both run on your own plan), or **Stacktape, without AI** (local scan) — and click **Analyze my project**.
2. On **Review**, compare the proposed architecture diagram and monthly cost estimate (fixed charges vs. usage) with your app. Switch from YAML to TypeScript if you prefer `stacktape.ts`, and try changing the region or database size to see the estimate update.
3. Click **Save and continue** to write `stacktape.yml` or `stacktape.ts` with `projectName` and `region` set. If `init` finds an existing config, it writes a [separate generated file](/getting-started/configure-your-stack#what-init-wrote).


> Screenshot: The setup wizard's Review step for an Express app: a Postgres database, the Express service and a database access server with their monthly prices, choices for database access and sleeping, the architecture diagram, and an estimate of $64 a month plus usage Caption: Review for an Express app with Postgres: prices per resource, choices for this app, the diagram and the monthly total.


## Deploy and open your stage in the Console

Run any package install command the CLI printed, then deploy the `dev` stage from your terminal:

```bash cli-check=defaults:region
npx stacktape deploy --stage dev
```

Keep `--config` if `init` wrote a generated copy, and pass `--aws-account <name>` if your organization has multiple connected accounts. Look for `DEPLOYMENT SUCCESSFUL` and your live URLs.

The browser wizard deploys only with AWS credentials on your machine; without them, its Deploy step shows **Connect AWS to deploy**. If you only connected AWS in the Console, expand **Deploy from your terminal instead** on the wizard's Deploy step and run that command. If you also have local AWS credentials for that same connected account, clicking **Deploy to dev** in the wizard deploys signed in and shows **Open in the Console** on the **Live** step.

### View your stage in the Console

If you kept **Projects** open in the Console, it watches for your first deploy and opens the project automatically. Otherwise open **Projects**, select your project, and open the `dev` stage to inspect live URLs, resources, **Logs**, **Metrics**, and deploy history.


You can also tail CloudWatch logs from your terminal using a resource name from your config (for example, `api`):

```bash cli-check=defaults:region
npx stacktape logs api --stage dev
```

If a first deploy fails, CloudFormation can leave a `CREATE_FAILED` stack with billable resources. Inspect the error in the Console's **Activity** log, fix it, and redeploy or delete the stack.

## Delete the test stage

[Deleting a stage](/cli/delete) permanently destroys its data, so back up anything you need first.

- **In the Console:** open the stage's **Settings** tab and click **Delete stage** (available when a Git repository is connected; otherwise **Show terminal command** gives you the CLI command).
- **In the CLI:**

```bash cli-check=defaults:region
npx stacktape delete --stage dev
```

Separately saved secrets, retained resources, and shared networks stay behind and can keep billing. See [Destroying stacks](/deployment-and-lifecycle/destroying-stacks).

## Try a sample app instead

The `hono-api` starter skips the browser wizard and deploys an HTTP API Gateway (`apiGateway`) and one 512 MB Lambda function (`api`) with no database or secrets. Use a new or empty `hello-hono` folder (confirming **Delete all files and continue?** removes everything in it, including hidden files).

```bash
npx stacktape init --starter-id hono-api --initialize-project-to hello-hono --config-format typescript
cd hello-hono
npm install
```

Deploy `dev` (add `--aws-account <name>` to all three AWS commands if your organization has multiple connected accounts):

```bash
npx stacktape deploy --project hono-api --stage dev --region eu-west-1
```

Open the printed `apiGateway` URL — `GET /` returns `{"message":"Hello from Hono on AWS Lambda!"}` and `GET /posts` returns two sample posts. Inspect logs in **Observability → Logs** in the Console or in your terminal (`Ctrl+C` stops following):

```bash
npx stacktape logs api --project hono-api --stage dev --region eu-west-1
```

Delete the test stack when you're done:

```bash
npx stacktape delete --project hono-api --stage dev --region eu-west-1
```

Run `npx stacktape init --starter-project` for an interactive list, or browse [Starter projects](/getting-started/starter-projects).
