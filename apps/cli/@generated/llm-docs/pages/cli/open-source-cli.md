# Use the CLI Without an Account

The Stacktape CLI is open source under the MIT license and deploys to your AWS account with your own AWS credentials. You can deploy, update, roll back, and delete stacks, run dev mode, estimate costs, and read logs, metrics, and secrets without a Stacktape account. The CLI sends anonymous usage telemetry by default, which you can turn off (see [Telemetry](#telemetry)).

The optional [Stacktape Console](/stacktape-console/console-overview) adds what a team shares: deploy history, daily AWS cost dashboards, budgets, alerts, error tracking, Git deployments, and access control. It is free up to $200 a month of managed AWS spend. You can connect it later with one command and import your existing stacks without redeploying.

## How the CLI chooses its mode

- **Signed in.** When the CLI has a Stacktape API key from [`npx stacktape login`](/cli/login) or the `STACKTAPE_API_KEY` environment variable, it works with the Console.
- **Without an account.** Otherwise, stack commands run on your local AWS credentials and never call the Stacktape API. Commands that work without an account never ask you to sign in.

Your infrastructure is the same in both modes: the same configuration produces the same stack name, deployment bucket, and AWS resources, apart from additions that Console features need.

## Deploy without an account

Pass `--profile` to choose a local AWS profile. If you use AWS IAM Identity Center, sign in with the AWS CLI first. See [AWS credentials](/getting-started/aws-credentials) for setup and the order in which the CLI checks profiles, environment variables and saved defaults.

```bash
aws sso login --profile my-dev-account
npx stacktape deploy --project my-app --stage dev --region eu-west-1 --profile my-dev-account
```

The stack deploys into the AWS account those credentials belong to. Resources get AWS service URLs or the [custom domains](/resources/networking/custom-domains) you configure.

## What works without an account

| Feature | Without an account | Why |
|---|---|---|
| Deploy, update, roll back, and delete stacks | Works | Runs against AWS with your credentials |
| Dev mode, scripts, bastion tunnels, and container sessions | Works | Runs on your machine and in your AWS account |
| Logs, metrics, secrets, and SSM parameters | Works | Read directly from your AWS account |
| Local cost estimates (`init`, `deploy`) and [`npx stacktape cost`](/cli/cost) | Works | Uses bundled AWS list prices and read-only calls to your AWS account |
| Alarms in config with `slack`, `ms-teams`, `discord`, `email`, or `webhook` channels | Works | CloudWatch alarms live in your AWS account and deliver notifications directly |
| Synthetic tests | Works | CloudWatch Synthetics runs them in your AWS account |
| PR preview deploys from your own CI | Works | Your CI job deploys and deletes stages with your AWS credentials |
| Shared deploy history, daily AWS Cost and Usage Report dashboards, budgets, and team access | Needs the Console | Stored by Stacktape and shared across your organization |
| Alarm channels of type `console-channel` and `slack-app`, and deploy notifications | Needs the Console | Delivered by the Console |
| Uptime checks | Needs the Console | Probes run in your AWS account; the Console collects and displays results |
| Error tracking, incidents, and incident AI | Needs the Console | Stacktape stores and groups the events |
| Default `*.stacktape-app.com` domains (including HTTPS for a load balancer, a CDN in front of one, or a Convex backend without its own domain) | Needs the Console | Stacktape owns that domain |
| Console Git deployments and Stacktape-managed EC2 runners (`--runner ec2`) | Needs the Console | The Console receives Git events and triggers builds |
| Organization guardrails, security reports, and the audit log | Needs the Console | Enforced and stored at the organization level |

Commands that read or change Console state ask you to sign in (or fail with `CONSOLE_SIGN_IN_REQUIRED` in non-interactive runs) and say why. These include `npx stacktape status`, `npx stacktape stack history`, `npx stacktape whoami`, `npx stacktape org *`, `npx stacktape project *`, `npx stacktape error *`, `npx stacktape incident *`, `npx stacktape alarm export`, and `npx stacktape deploy --runner ec2`.

### When the configuration uses a Console feature

If your configuration enables a Console-only feature while you are not signed in, validation stops with `CONFIG_NEEDS_CONSOLE` before anything deploys. The error names the feature and explains how to fix it.

```
Uptime checks (`apiHealth`) need the Stacktape Console (free up to $200/month of AWS spend). Run: stacktape connect — your stacks are added as they are, no redeploy. Or remove the uptime-check resources.
```

## Connect the Console later

Run [`npx stacktape connect`](/cli/connect) from a terminal with your AWS credentials configured:

```bash
npx stacktape connect --profile my-dev-account
```

1. If needed, sign in through the browser or enter an API key.
2. It reuses an active connection. For a new connection, it creates a cross-account IAM role stack in `eu-west-1` (the same setup as [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)). Existing application stacks are not modified.
3. It discovers the Stacktape stacks already in that account and prints a link to your Console projects page, where they appear as projects and stages.

`npx stacktape connect` never redeploys, renames, or replaces your application stacks. Future signed-in deploys are recorded in the Console and can use Console features.

The Console is free up to $200 a month of managed AWS spend per organization. See [Billing and subscription](/stacktape-console/billing-and-subscription).

### Go back to working without an account

Run [`npx stacktape logout`](/cli/logout) to remove the local CLI session. In CI, remove `STACKTAPE_API_KEY`. Nothing you deployed changes; revoking the cross-account IAM role in AWS is a separate step if you also want to disconnect the account from the Console.

A stage serving on a default `*.stacktape-app.com` domain keeps running, but the CLI refuses to deploy it without an account because an account-free deploy would remove that domain. Add a custom domain first, or deploy signed in.

## CI/CD without an account

Give your CI job AWS credentials and run the CLI without setting `STACKTAPE_API_KEY`. This GitHub Actions example assumes an npm project with a lockfile and a local Stacktape dependency. Replace the sample ARN with a deployment role that trusts GitHub's OIDC provider for this repository and branch. Check the target first because `--yes` approves potentially destructive updates.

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

Other CI providers work the same way: provide AWS credentials in the job, then run `npx stacktape deploy --yes`. See [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) for more providers.

## Hints about the Console

Without an account, the CLI can print one dim line mentioning the Console after a successful deploy, such as on the first deploy of a project:

```
Deploy history, costs and alerts for this stage, shared with your team: stacktape connect (free)
```

It can also print a hint after a deploy waits on another machine's stack lock. Hints never open a browser or prompt for input, appear only in interactive terminals after the command finishes, and show at most once per project. They never appear in CI, JSON or agent output, `--quiet` mode, or after a failure. Set `STP_NO_HINTS=1` to disable them.

## Telemetry

The CLI sends usage telemetry to [PostHog](https://posthog.com) in the EU so we can see which commands fail and where people get stuck. Set `STP_DISABLE_TELEMETRY=1` or `DO_NOT_TRACK=1` to turn telemetry off completely.

In both modes, PostHog derives an approximate location (country and city) from your IP address and discards the IP address itself. CLI telemetry excludes configuration values, source code, environment variable values and AWS credentials. Signed-in commands can also create [Console activity records](/stacktape-console/console-overview) separately from telemetry.

### Without an account

On first run, the CLI tells you what it sends and how to opt out before sending anything. If a future version adds fields, the CLI shows the notice again first. Account-free telemetry is always off in CI.

After every command, it sends only:

- the command name, duration, and outcome (with error code and category on failure)
- for `deploy` and `dev`, the resource types in your config (such as `web-service` or `function`) and total resource count
- the CLI version, build environment, OS, CPU architecture, and IANA time zone (such as `Europe/Prague`)
- whether it ran in a terminal or CI, which coding agent started it (such as `claude-code`), and which hosted workspace it ran in (such as `codespaces`)
- a random installation ID, a random run ID, and whether it ran on a Stacktape machine

When `npx stacktape init` ends, it also sends session metrics:

- how far it got (such as whether the config was written or the deploy succeeded) and any deploy error code
- fixed labels for detected frameworks, dependency kinds, existing deployment tools, and resource types
- counts of services, decisions, changed answers, and open questions
- setup mode, browser or terminal, coding agent and whether it was skipped, capacity, availability, data protection and database access
- analysis and deploy durations, repair count, and local verification results

When a Console hint is printed, it sends which hint was shown.

Account-free telemetry never sends project, stack, stage, resource, or AWS account names or IDs, file paths, configuration contents, or error messages. If you later sign in on the same machine outside CI with telemetry enabled, earlier anonymous events from that installation are linked to your Stacktape user.

### When you are signed in

When signed in, the CLI sends usage statistics and CLI crash reports linked to your Stacktape user and organization:

- **After every command:** the command name, option names you used (never their values), duration, outcome, OS, CPU architecture, locale, time zone, CLI version, run context (terminal, CI system, hosted workspace, coding agent), and for `deploy` and `dev`, resource types and count.
- **When `npx stacktape init` ends:** the same session metrics listed above.
- **When a command fails:** the error code, category, and, for errors about AWS, your stack, authentication, the Stacktape API or the CLI itself, the masked error message. Messages from errors in your configuration, code, hooks, or builds are not sent because they quote your files and command output.
- **When the CLI crashes:** the error type, message, and stack trace, command name, option names, OS, CPU architecture, runtime version, run ID and run context. The CLI prints an error ID you can share with support. Only crashes of the CLI itself are reported this way.
- **Identity:** a random machine ID linked to your Stacktape user and organization, with your account email and name. Outside CI, earlier anonymous events from the same machine are linked to your user too.

Before any error message or crash report leaves your machine, the CLI masks tokens and credentials, email and IP addresses, AWS account IDs, and the user name in home-directory paths. Error messages can still contain other text such as file or resource names.

## License

The CLI is open source under the [MIT license](https://github.com/stacktape/stacktape/blob/main/LICENSE) on [GitHub](https://github.com/stacktape/stacktape). The Stacktape Console is a proprietary hosted service.

## FAQ

### Do I need a Stacktape account to deploy?

No. The CLI deploys with your own AWS credentials. You need an account only for Console features such as shared deploy history, alerts, error tracking, and Git deployments.

### Will connecting the Console change my stacks?

No. `npx stacktape connect` creates a separate cross-account IAM role stack in `eu-west-1`, discovers the Stacktape stacks already in your AWS account, and lists them in the Console without redeploying. Later deploys add only what the Console features you enable need.

### Does the CLI contact Stacktape when I'm not signed in?

It does not call the Stacktape API, and a deploy never depends on a Stacktape service. It can still make these requests:

- the anonymous telemetry described above, unless you turn it off
- a check for a newer CLI version and short service notices
- downloads of Stacktape's public CloudFormation resource types from a public S3 bucket when a stack uses them (no sign-in involved)

To try an account-free deployment, follow the [Quickstart](/getting-started/quickstart).
