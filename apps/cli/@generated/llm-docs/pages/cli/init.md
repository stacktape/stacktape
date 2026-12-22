# init

`stacktape init` reads an existing repository and generates a deployable Stacktape configuration for it.

It opens a local wizard in your browser and inspects your code **on your machine** using a coding agent you already have installed (Claude Code or Codex). Where your code is silent, it picks sensible defaults and shows the evidence behind every resource so you can edit anything. Neither your source code nor the generated configuration is sent to Stacktape: monthly cost estimates are computed locally from the AWS price list bundled with the CLI.

Your local coding agent still sends the files it reads to its own model provider under your account, using read-only tools only (it cannot run scripts or install packages). To keep all code off AI providers too, select **Stacktape, without AI** to run the local manifest scanner instead.

## Usage

```bash
stacktape init
```

Run it inside the project directory. The command starts a `http://127.0.0.1:…` wizard and opens it in your browser. Keep the terminal running until you finish, then press Ctrl+C.

Ctrl+C prints where you left off (saved file, deploy command, or app URL) and never undoes AWS changes. Pressing it mid-deploy lets AWS finish what already started, keeps saved secrets, and prints the stack link and delete command for a new stack.

## What happens, in order

1. **Analyze.** Check the directory and detected tools, then click **Analyze my project**. Stacktape scans Docker Compose, Dockerfiles, Procfiles, Render/Fly.io/Heroku manifests, and supported Serverless Framework, SAM, SST, CDK, and Terraform declarations. If static analysis answers everything, the coding agent is skipped.
2. **Review.** Inspect the architecture diagram, editable config, and monthly cost estimate. You can enter any required secrets here (they are saved to AWS Secrets Manager only when you deploy). Adjusting settings such as region or database size updates the proposal immediately. Choose YAML or TypeScript and click **Save and continue** (you can stop here).
3. **Deploy.** If you are signed in to Stacktape with a connected AWS account, the wizard can deploy through it without local AWS credentials (pass `stacktape init --aws-account <account-name>` to pick a specific connected account). Otherwise, sign in to AWS directly in the wizard without the AWS CLI — using **Sign in with your browser** (root or IAM user), **Through my company** (IAM Identity Center), or **With an access key** — or select an existing local profile. Your local credentials stay on your computer and are never sent to Stacktape. The wizard checks the AWS account, region, and target stack and blocks unsafe targets. Review the target and any secret or migration prompts, then click **Deploy to dev** or **Update dev**. If you are not signed in to Stacktape, clicking Deploy lets you either sign up or sign in to a free Stacktape account (which can also connect your AWS account and returns to the wizard to deploy) or choose **Deploy without an account** to deploy with your local AWS credentials (see [Using Stacktape without an account](/without-an-account/overview)). On certain deploy failures, the wizard can ask the agent to repair the config and retry up to twice.
4. **Live.** Open your deployed URLs and see the cost estimate, deploy duration, and commands to redeploy or [delete the test stage](/getting-started/quickstart#delete-the-test-stage).

## Who reads your code

`init` uses a coding agent already installed on your machine under your own subscription; there is no Stacktape-hosted AI fallback. If no local agent is available, **Without AI** performs deterministic static analysis locally.

| Agent | How it is used |
|---|---|
| **Claude Code** | Built-in tools are disabled; it only gets Stacktape's read-only tools. You can pick the model. |
| **Codex** | Runs read-only in a scratch working directory because its patch tool cannot be disabled. |
| **Without AI** | Scans package manifests, Compose, Dockerfiles, Procfiles, Render/Fly.io/Heroku manifests, supported IaC files, lockfiles, and env variable names locally. Free and instant, with more defaults. |

Imported manifests describe what the project expects; they do not give `init` access to your other provider or touch existing infrastructure. A Stacktape deploy always creates a separate stack.

The agent cannot write to your repository, access the network through Stacktape, or author wizard copy: it returns structured findings, and Stacktape renders all wizard text.

## Important flags

### `--coding-agent`

Which agent reads the project. `auto` (the default) takes the best one installed. Naming one that is not
installed fails rather than quietly using another.

```bash
stacktape init --coding-agent claude-code
stacktape init --coding-agent none          # static analysis only
```

### `--headless`

Runs init in the terminal instead of opening a browser. Use it in a container or in CI. It reads the
project, prints the resources with their price, what was decided for you and the secrets the deploy needs,
writes the configuration, and prints the command that deploys it. Nothing prompts, and it doesn't deploy.
Init also runs this way on its own in CI and on Linux without a display. If there is nothing to deploy, it
writes no file and fails.

```bash
stacktape init --headless
```

### `--no-browser`

In browser mode, prints the local wizard address without opening the browser. In CI and on Linux without a
display, `init` runs in the terminal even with this flag.

```bash
stacktape init --no-browser
```

### `--infrastructure-type`

Sets server and database sizes, copy count, and backup retention. Without this flag, `init` picks sizes
based on your project.

- **`low-cost`**: smallest server and database sizes, one copy, and 1 day of backups.
- **`standard`**: medium sizes, one copy that scales up to three, and 7 days of backups.
- **`production`**: larger sizes, at least two copies, a standby database, and 14 days of backups.

```bash
stacktape init --infrastructure-type production
```

### `--config-format`

`yaml` (the default) or `typescript`. In the browser this is chosen on the Review step instead, once you
have seen what is in the file.

```bash
stacktape init --headless --config-format typescript
```

### `--project-directory`

The project to read. Defaults to the current directory.

```bash
stacktape init --project-directory ./my-app
```

### `--starter-id`, `--starter-project`

Initialize from a ready-made project instead of reading yours. These skip the wizard entirely.
`--starter-project` shows the list of starters; `--starter-id` takes the ID of one from
[Starter projects](/getting-started/starter-projects). Init downloads the starter, prints its resources
with their estimated price, and prints the commands that run it in dev mode and deploy it.

```bash
stacktape init --starter-id expressjs-api-postgres
```

### `--initialize-project-to`

Where a starter project's files are placed.


> **Warning:** If the directory is not empty, the CLI warns and asks `Delete all files and continue?`. Answering yes deletes
its contents. Point it at a new or empty directory.


## Existing and generated configuration files

Init preserves `stacktape.yml`, `stacktape.yaml`, `stacktape.ts` and `stacktape.js`. When one exists, it writes `stacktape.generated.yml` or `.ts` beside it, replacing any previous file at that generated path. Review or save edits to an existing generated file before rerunning init. For a TypeScript config in a project with `package.json`, init also adds or updates the `stacktape` dependency to match the CLI and prints the install command; it does not run the package manager. Deploy the generated config with `--config`, or merge it yourself:

```bash
stacktape deploy \
  --config stacktape.generated.yml \
  --project <project-name> \
  --stage dev \
  --region eu-west-1
```

## Examples

Read the project with Claude Code's most careful model:

```bash
stacktape init --coding-agent claude-code
```

No agent, no browser, cheapest infrastructure: a configuration in one step.

```bash
stacktape init --headless --coding-agent none --infrastructure-type low-cost
```

## Related commands

- [`deploy`](/cli/deploy): deploy the configuration `init` wrote.
- [`dev`](/cli/dev): run the project locally against a minimal dev stack.
- [`delete`](/cli/delete): remove everything a deploy created.

## FAQ

### Does my code leave my machine?

Stacktape never receives your source code or generated configuration; prices are calculated locally. If you pick Claude Code or Codex, that agent sends files it reads to its own model provider under your account; **Stacktape, without AI** sends no code anywhere. Outcome telemetry is linked to your account when you are signed in; turn it off with `STP_DISABLE_TELEMETRY=1`.

### What about my .env files?

Analysis reads environment variable names (and locally inspects connection-string schemes and hosts to detect databases), stopping citations at `=`. On the **Review** or **Deploy** step, the secrets form can prefill matching values from `.env` for you to review; values are saved to AWS Secrets Manager only when you deploy.

### How do I run init non-interactively, in CI or from an AI coding agent?

Pass `--headless` (or `--agent` for JSONL output). Nothing prompts: `init` writes the configuration and outputs the resources, prices, required secret commands, and deploy command.

### What happens when the deploy fails?

Account errors (expired credentials, missing permissions, quotas) are shown directly without retrying. For code or config errors, the selected coding agent inspects the error, updates the proposal, and retries up to twice before stopping (with **Without AI**, failures stop immediately).

### Will init overwrite files in my project?

`init` never overwrites an existing `stacktape.yml`, `stacktape.yaml`, `stacktape.ts`, or `stacktape.js`. It writes `stacktape.generated.yml` or `.ts` instead (replacing any prior generated file) and updates the `stacktape` dependency in `package.json`. For starters, confirming **Delete all files and continue?** empties the target directory, including hidden files.
