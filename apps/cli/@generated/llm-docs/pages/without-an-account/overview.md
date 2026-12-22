# Use the CLI without an account

The Stacktape CLI is open source under the [MIT license](https://github.com/stacktape/stacktape/blob/main/LICENSE) and deploys to AWS using your local AWS credentials — no Stacktape account and no Stacktape servers required.

When the CLI has no login session (no [`stacktape login`](/cli/login) and no `STACKTAPE_API_KEY`), stack commands run directly against AWS and never call the Stacktape API. The same config produces the same resources as a signed-in deploy, except that a signed-in deploy also adds default `*.stacktape-app.com` domains and error tracking.

## Deploy without an account

Configure [local AWS credentials](/without-an-account/aws-credentials) (browser sign-in, IAM Identity Center SSO, an access-key profile, or environment variables — no AWS CLI required) and deploy with `--profile`:

```bash
npx stacktape aws login --profile my-dev-account
npx stacktape deploy --project my-app --stage dev --region eu-west-1 --profile my-dev-account
```

Resources get AWS service URLs or the [custom domains](/resources/networking/custom-domains) you configure.

## What works without an account

| Feature | Without an account | Why |
| --- | --- | --- |
| Deploy, update, roll back, and delete stacks | Works | Runs against AWS with your credentials |
| Dev mode, scripts, bastion tunnels, container sessions | Works | Runs on your machine and in your AWS account |
| Logs, metrics, secrets, and SSM parameters | Works | Read directly from your AWS account |
| [Cost estimates](/managing-costs/cost-estimates) in `init` and `deploy` | Works | Uses the AWS list prices bundled with the CLI |
| Alarms in config (`slack`, `ms-teams`, `discord`, `email`, `webhook`) and synthetic tests | Works | CloudWatch alarms and Synthetics run in your AWS account |
| PR previews from your own CI | Works | Your CI job deploys and deletes stages with your AWS credentials |
| [Savings for deployed stages](/cli/cost) (`stacktape cost`) | Needs a free account | The rules run on Stacktape's servers; no connected AWS account needed |
| Shared deploy history, AWS spend dashboards, budgets, team RBAC / SSO | Needs Console | Stored by Stacktape and shared across your organization |
| `console-channel` and `slack-app` alarm channels, deploy notifications | Needs Console | Delivered by the Console |
| Uptime checks, error tracking, incidents, incident AI | Needs Console | Console collects and groups results |
| Default `*.stacktape-app.com` domains, and [names you choose under it](/resources/networking/custom-domains#addresses-under-stacktape-appcom) | Needs Console | Stacktape owns that domain |
| Console Git deployments and `--runner ec2` | Needs Console | Console receives Git events and triggers runners |
| Organization guardrails, security reports, audit log | Needs Console | Enforced and stored at the organization level |

Commands that need an account (`cost`, `status`, `stack history`, `whoami`, `org *`, `project *`, `error *`, `incident *`, `alarm export`, `deploy --runner ec2`) ask you to sign in (or fail with `CONSOLE_SIGN_IN_REQUIRED` in non-interactive runs).

If your config enables a Console-only feature while signed out, validation stops with `CONFIG_NEEDS_CONSOLE` before anything deploys and names the feature to remove.

## CI/CD without an account

Provide AWS credentials in your CI job (for example, an IAM role trusting GitHub's OIDC provider) and leave `STACKTAPE_API_KEY` unset. Check the target first because `--yes` approves potentially destructive updates.

```yaml
name: Deploy
on:
  push:
    branches: [main]
permissions:
  id-token: write
  contents: read
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: npm ci
      - uses: aws-actions/configure-aws-credentials@v5
        with:
          role-to-assume: arn:aws:iam::123456789012:role/github-deploy
          aws-region: eu-west-1
      - run: npx stacktape deploy --project my-app --stage production --region eu-west-1 --yes
```

Other CI providers work the same way: supply AWS credentials in the job and run `npx stacktape deploy --yes`. See [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) for other providers.

## Connect the Console later

When you want deploy history, cost dashboards, alerts, error tracking, or team access (free up to $200/month of managed AWS spend), run [`npx stacktape connect`](/cli/connect):

```bash
npx stacktape connect --profile my-dev-account
```

1. Signs you in through the browser (or an API key) if needed.
2. Creates a separate cross-account IAM role stack in `eu-west-1` if the account isn't connected yet. Existing app stacks are untouched.
3. Discovers Stacktape stacks already in that account and lists them in the Console without redeploying or renaming them.

### Go back to working without an account

Run [`npx stacktape logout`](/cli/logout) and remove `STACKTAPE_API_KEY` in CI. Running apps stay untouched (deleting the cross-account IAM role in AWS is a separate step if you also want to disconnect the account from the Console). For all the steps, see [Leaving Stacktape](/for-ctos/leaving-stacktape).

If a stage uses a default `*.stacktape-app.com` domain, it keeps serving, but an account-free redeploy is blocked because it would remove that domain. Add a custom domain first, or deploy signed in.

## Hints about the Console

In interactive terminals, the CLI can print one dim hint line mentioning `stacktape connect` after a first project deploy or after waiting on another machine's stack lock — at most once per project, never in CI, JSON/agent output, `--quiet`, or on failures. Set `STP_NO_HINTS=1` to disable hints.

## Telemetry

The CLI sends usage telemetry to [PostHog](https://posthog.com) in the EU so we can see which commands fail and where users get stuck. Set `STP_DISABLE_TELEMETRY=1` or `DO_NOT_TRACK=1` to turn it off completely.

In both modes, PostHog derives approximate country and city from your IP address and discards the IP. Telemetry never sends configuration values, source code, environment variable values, or AWS credentials. Signed-in commands can create [Console activity records](/stacktape-console/console-overview) separately.

### Without an account

On first run, the CLI tells you what it sends and how to opt out before sending anything (and notifies again if a future version adds fields). Account-free telemetry is always off in CI.

- **After every command:** command name, duration, outcome (with error code and category on failure); for a failed deploy, the phase, the AWS error code (such as `AccessDenied`), and the types of the failed AWS resources; for `deploy` and `dev`, resource types and count; CLI version, build environment, OS, CPU architecture, IANA time zone; whether it ran in a terminal or CI, coding agent name, hosted workspace name; random installation ID, random run ID, and whether it ran on a Stacktape machine.
- **When `npx stacktape init` ends:** outcome step, which wizard actions failed, and any deploy error code; fixed labels for detected frameworks, dependency kinds, existing deployment tools, and resource types; counts of services, decisions, changed answers, and open questions; setup mode, browser or terminal, coding agent (and whether skipped), capacity, availability, data protection, and database access; analysis and deploy durations, repair count, and local verification results.
- **When the `init` page crashes in your browser:** the error type, where in Stacktape's page code it happened, and which screen was open.
- **Console hints:** which hint was shown. When `init` shows its sign-up box: whether that was before a deploy or after a failed one, and whether you deployed without an account.

Account-free telemetry never sends project, stack, stage, resource, or AWS account names or IDs, file paths, config contents, or error messages. If you later sign in on the same machine outside CI with telemetry on, earlier anonymous events from that installation link to your Stacktape user.

### When you are signed in

When signed in, the CLI sends usage statistics and CLI crash reports linked to your Stacktape user and organization:

- **After every command:** command name, option names (never values), duration, outcome, OS, CPU architecture, locale, time zone, CLI version, run context (terminal, CI, hosted workspace, coding agent), and for `deploy`/`dev`, resource types and count.
- **When `npx stacktape init` ends:** the same session metrics listed above.
- **When a command fails:** error code, category, and — for AWS, stack, auth, Stacktape API, or CLI errors — the masked error message (config, code, hook, and build error messages are excluded because they quote your files and output).
- **When the CLI crashes:** error type, message, stack trace, command name, option names, OS, CPU architecture, runtime version, run ID, and run context (with an error ID you can share with support).
- **Identity:** random machine ID linked to your user, organization, email, and name (outside CI, earlier anonymous events from the same machine link to your user).

[`stacktape cost`](/cli/cost#what-it-sends-to-stacktape) also sends the names, sizes, and hourly metrics of the resources it checks, because its rules run on Stacktape's servers.

Before error messages or crash reports leave your machine, the CLI masks tokens, credentials, email addresses, IP addresses, AWS account IDs, and home-directory usernames. Messages can still contain resource or file names.

## FAQ

### Will connecting the Console change my stacks?

No. `npx stacktape connect` creates a separate cross-account IAM role stack in `eu-west-1` and imports your existing stacks into the Console without redeploying or renaming them.

### Does the CLI contact Stacktape when I'm not signed in?

It never calls the Stacktape API, and deploys do not depend on Stacktape servers. Unless disabled, it can still send the anonymous telemetry above, check for newer CLI versions and service notices, and download Stacktape's public CloudFormation resource types from a public S3 bucket when a stack uses them.
