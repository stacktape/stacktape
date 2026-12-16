# How Stacktape works

Stacktape compiles your config (`stacktape.ts`, `stacktape.yml`, or `stacktape.json`) into a standard AWS CloudFormation template and deploys it straight into your AWS account. Traffic hits AWS directly, and your app keeps running even without Stacktape.

## Projects, stages, and stacks

- **Project** (`projectName`, such as `my-app`): your application.
- **Stage** (`--stage`, such as `dev`, `staging`, `production`, `pr-42`): an isolated environment of that project. Stage names use lowercase letters, numbers, and hyphens (at least 2 characters).
- **Stack**: each `(project, stage)` pair deploys as one CloudFormation stack named `{projectName}-{stage}` (for example `my-app-dev`) in one of 21 supported AWS regions (see `--region` in the [`deploy` reference](/cli/deploy)).

Each stage has its own stack. Updating `my-app-dev` leaves `my-app-production` untouched. You can keep stages in one AWS account or deploy stages like `production` to a separate connected AWS account with `--aws-account <name>`.


When a stack needs a VPC, eligible non-production stages share one per account and region by default, while production stages get their own. Choose before deploying because an existing stage keeps its network. See [Stages and environments](/configuration/stages-and-environments#production-and-non-production-stages).

## What lands in your AWS account

On the first full deploy, Stacktape creates two things in your target AWS account and region:

1. **Deployment artifacts outside the stack:** an S3 deployment bucket (Lambda bundles and compiled templates) and an ECR repository (container images).
2. **One CloudFormation stack (`{projectName}-{stage}`):** your declared resources plus the networking, IAM roles, and log groups they need.


> Picture: your repository holds the app code (`src/server.ts`) and `stacktape.ts`, which declares `api` (a web service with `connectTo: [mainDb]`) and `mainDb` (Postgres 16). `stacktape deploy`, run with your AWS credentials, creates the CloudFormation stack `my-app-dev` in your AWS account: users reach `api` over HTTPS through an HTTP API and a VPC link, and `api` connects to `mainDb` inside the VPC. The stack also holds the ECS cluster and service, IAM roles, security groups and CloudWatch logs. Outside the stack, the account also holds the S3 deployment bucket and the ECR image repository. The optional Stacktape Console (deploy history, costs and alerts) is never in the request path.


The CLI builds your code, uploads artifacts to S3 or ECR, and submits the template to CloudFormation. On later deploys, eligible [code-only changes](/getting-started/develop-and-redeploy) to Lambda functions and ECS services skip CloudFormation and update in seconds.

## From config to plain CloudFormation

High-level resources in `stacktape.ts` expand into standard CloudFormation resources:

| Layer | Generated in CloudFormation |
| --- | --- |
| Networking | Subnets, route tables, and security groups, or references to a shared network |
| IAM | Roles and policies granting access through [`connectTo`](/configuration/connecting-resources) |
| Routing | API Gateways, load balancers, CloudFront CDNs, and TLS wiring |
| Logging | CloudWatch log groups for compute resources |

Inspect the compiled template (`compiled-template.yaml`) or preview changes against a deployed stack at any time (assuming your config declares `projectName` and `region`):

```bash cli-check=defaults:region
npx stacktape synth --stage dev
npx stacktape diff --stage dev
```

When you need an AWS setting Stacktape doesn't expose directly, use `overrides`, `transforms`, raw `cloudformationResources`, or AWS CDK constructs without leaving Stacktape. See [Overrides and escape hatches](/configuration/overrides-and-escape-hatches).

## What stays in AWS vs. what the Console stores

Application data, full logs, secrets, and builds stay in your AWS account, and the Console stores operational data such as deploy history, copies of your AWS cost reports, incidents, and masked errors: see [what leaves your AWS account](/for-ctos/what-leaves-your-aws-account).

## What costs money and who bills it

- **AWS** bills you directly for the resources you run, so AWS credits apply. Reviewing a proposal in `npx stacktape init` creates no AWS resources.
- **Stacktape Console** is free up to $200 of managed AWS spend per organization per calendar month (UTC) across connected accounts. Above $200, the Flexible plan charges one rate on that month's managed spend, from 29% (up to $1,000) down to 19% (above $25,000), never per seat. See [Billing and subscription](/stacktape-console/billing-and-subscription).

The CLI is MIT-licensed and also works without a Stacktape account — see [Without a Stacktape account](/without-an-account/overview) for account-free mode and CLI telemetry.
