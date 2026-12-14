# How Stacktape works

Stacktape compiles your config (`stacktape.ts`, `stacktape.yml`, or `stacktape.json`) into a standard AWS CloudFormation template and deploys it straight into your AWS account. Traffic hits AWS directly, and your app keeps running even without Stacktape.

## Projects, stages, and stacks

- **Project** (`projectName`, such as `my-app`): your application.
- **Stage** (`--stage`, such as `dev`, `staging`, `production`, `pr-42`): an isolated environment of that project. Stage names use lowercase letters, numbers, and hyphens (at least 2 characters).
- **Stack**: each `(project, stage)` pair deploys as one CloudFormation stack named `{projectName}-{stage}` (for example `my-app-dev`) in one of 21 supported AWS regions (see `--region` in the [`deploy` reference](/cli/deploy)).

Each stage has its own stack. For example, updating the service in `my-app-dev` leaves the service in `my-app-production` running its existing version. You can keep stages in one AWS account or deploy stages like `production` to a separate account by switching credentials.

When a VPC is needed, eligible non-production stages share one per account and region by default. Production stages get their own by default. Choose before deploying because an existing stage keeps its network. See [Stages and environments](/configuration/stages-and-environments#production-and-non-production-stages).

## What lands in your AWS account

On the first full deploy, look for these in the target account and region.

1. **Deployment artifacts outside the stack:** an S3 deployment bucket (Lambda bundles and compiled templates) and an ECR repository (container images), created on the first deploy.
2. **One CloudFormation stack (`{projectName}-{stage}`):** your declared resources plus the networking, IAM roles, and log groups they need.


> Picture: your repository holds the app code (`src/server.ts`) and `stacktape.ts`, which declares `api` (a web service with `connectTo: [mainDb]`) and `mainDb` (Postgres 16). `stacktape deploy`, run with your AWS credentials, creates the CloudFormation stack `my-app-dev` in your AWS account: users reach `api` over HTTPS through an HTTP API and a VPC link, and `api` connects to `mainDb` inside the VPC. The stack also holds the ECS cluster and service, IAM roles, security groups and CloudWatch logs. Outside the stack, the account also holds the S3 deployment bucket and the ECR image repository. The optional Stacktape Console (deploy history, costs and alerts) is never in the request path.


The CLI builds your code, uploads artifacts to S3 or ECR and submits the template to CloudFormation. On later deploys, eligible [code-only changes](/getting-started/develop-and-redeploy) to Lambda functions and ECS services can skip the CloudFormation update.

## From config to plain CloudFormation

High-level resources in `stacktape.ts` expand into standard CloudFormation resources:

| Layer | Generated in CloudFormation |
| --- | --- |
| Networking | Subnets, route tables and security groups, or references to a shared network |
| IAM | Roles and policies granting access through [`connectTo`](/configuration/connecting-resources) |
| Routing | API Gateways, load balancers, CloudFront CDNs, and TLS wiring |
| Logging | CloudWatch log groups for compute resources |

[`npx stacktape synth`](/cli/synth) writes `compiled-template.yaml`. [`npx stacktape diff`](/cli/diff) previews changes against a deployed stack. Both need AWS credentials. These commands assume your config declares `projectName` and `region`. Pass `--profile <name>` to select a different local AWS profile.

```bash cli-check=defaults:region
npx stacktape synth --stage dev
npx stacktape diff --stage dev
```

When you need an AWS setting Stacktape doesn't expose directly, use `overrides`, `transforms`, raw `cloudformationResources`, or AWS CDK constructs without leaving Stacktape. See [Overrides and escape hatches](/configuration/overrides-and-escape-hatches).

## Open-source CLI vs optional Console

The CLI is MIT-licensed and works without a Stacktape account. Without a login session or `STACKTAPE_API_KEY`, deploys use your local AWS credentials.

| Works with AWS credentials alone (CLI) | What the optional Console adds |
| --- | --- |
| Deploy, update, roll back, and delete stacks | Team access (RBAC, SSO/SCIM) and shared deploy history |
| Local dev mode, logs, metrics, secrets, parameters, scripts, tunnels | Actual AWS spend dashboards, budget alerts, guardrails, audit log |
| Local cost estimates and [`npx stacktape cost`](/cli/cost) | Git push-to-deploy, sleeping PR previews, `deploy --runner ec2` |
| Your own CI (including AWS OIDC and per-PR stages) | Error tracking, incidents, uptime checks, hosted incident AI |
| CloudWatch alarms (`slack`, `ms-teams`, `discord`, `email`, `webhook`) and synthetic tests | `console-channel` and `slack-app` alarm channels, deploy notifications |
| AWS service URLs or your own [custom domains](/resources/networking/custom-domains) | Stacktape-managed `*.stacktape-app.com` default domains |

If you enable a Console-only feature while signed out, validation names the feature and stops the deploy. Console-only commands (`status`, `stack history`, `whoami`, error/incident commands) require signing in.

### Connect or leave the Console later

Add the Console at any time with [`npx stacktape connect`](/cli/connect):

```bash
npx stacktape connect --profile my-dev-account
```

`connect` signs you in if needed. A new connection creates a separate CloudFormation stack in `eu-west-1` with a cross-account IAM role. The Console discovers existing stacks without redeploying them. Future signed-in deploys appear in its history.

Run [`npx stacktape logout`](/cli/logout) (and remove `STACKTAPE_API_KEY` in CI) to return to account-free mode. Stages serving on a `*.stacktape-app.com` domain need a custom domain before redeploying without an account.

For AWS-hosted workloads, application data, full logs and build artifacts stay in your account. The Console can store error excerpts, uptime results, security findings, deploy history and cost summaries. See [CLI telemetry and how to opt out](/cli/open-source-cli#telemetry).

## What costs money and who bills it

- **AWS** bills you directly for the resources you run. Reviewing a proposal with `npx stacktape init` creates no AWS resources.
- **The CLI** is free at any AWS spend.
- **The Console** is free up to $200 of managed AWS spend per organization per calendar month (UTC). Only charges for Stacktape-managed stacks across connected accounts count. Your first overage starts a one-time seven-day grace period. After that, going over the limit pauses new Console, Git and signed-in CLI deploys and dev starts until you upgrade or the next month begins. Running apps, rollbacks and deletion remain available.

Flexible charges one rate on that month's managed spend, from 29% up to $1,000 down to 19% above $25,000. See [Billing and subscription](/stacktape-console/billing-and-subscription).

Next, configure [AWS credentials](/getting-started/aws-credentials) so Stacktape deploys to the right account.
