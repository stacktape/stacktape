# The best way to use AWS for startups and small teams.

AWS is the best cloud there is. It just wasn't built for a team your size. Stacktape fixes that.

Runs the setup wizard. It reads your repo and proposes your AWS setup with its monthly cost. Nothing deploys yet.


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


No sign-up or AWS keys required.

- [Quickstart](/getting-started/quickstart)
- [Start from a starter](/getting-started/starter-projects)
- [Set up with your coding agent](/using-with-ai/overview)


### Infrastructure designed like a senior DevOps team would

AWS has more than 200 services, and your app needs a handful. You declare your services and databases in one file, and Stacktape wires the VPC, security groups, scoped IAM roles, HTTPS routing and CloudWatch logs into plain CloudFormation that you can override or extend with AWS CDK.

[Overrides and escape hatches](/configuration/overrides-and-escape-hatches)


### Code-only deploys that skip CloudFormation

A code change shouldn't wait for an infrastructure deploy. When only your code changed, Stacktape updates Lambda functions and ECS containers directly through AWS APIs: 14.5 s median across 25 changed Lambda functions (vs. 56.7 s on Serverless and 71.8 s on AWS CDK), and 4.1 s for a Node.js Fargate service with [opt-in code swap](/deployment-and-lifecycle/code-swap).

[Fast deployments](/deployment-and-lifecycle/deploying-stacks)


### Cost dashboards show charts. Stacktape sends your team the exact config edit that safely cuts your AWS bill.

[`stacktape cost`](/cli/cost) reads 14 days of usage from your deployed stages and lists each saving with its config change. It puts a dollar amount only on changes it could check are safe. Staging and preview stages can also [sleep](/managing-costs/sleeping-stages) outside working hours or while nobody uses them.

[Managing costs](/managing-costs/overview)


### Your AWS account, no lock-in

Your uptime shouldn't depend on ours: traffic goes straight to AWS and AWS bills you directly, so your credits apply. Everything runs as plain CloudFormation deployed by an MIT-licensed CLI, and your stacks keep running if you disconnect the Console or stop using Stacktape.

[Use the CLI without an account](/cli/open-source-cli)


## How it works

You keep one typed `stacktape.ts` file beside your application code. `stacktape deploy` packages your code and turns those declarations into a CloudFormation stack in your AWS account.


> Picture: your repository holds the app code (`src/server.ts`) and `stacktape.ts`, which declares `api` (a web service with `connectTo: [mainDb]`) and `mainDb` (Postgres 16). `stacktape deploy`, run with your AWS credentials, creates the CloudFormation stack `acme-shop-production` in your AWS account: users reach `api` over HTTPS through an HTTP API and a VPC link, and `api` connects to `mainDb` inside the VPC. The stack also holds the ECS cluster and service, IAM roles, security groups and CloudWatch logs.


`stacktape deploy` builds the container image, pushes it to ECR in your AWS account and creates the `acme-shop-production` stack, with the VPC, security groups, scoped IAM roles, HTTP API routing and CloudWatch logs it needs. Requests hit AWS directly. The Stacktape Console never sits in the request path.


Example (stacktape.ts):

```typescript
import {
  $Secret, defineConfig, JsBundleImagePackaging,
  RdsEnginePostgres, RelationalDatabase, WebService
} from 'stacktape';

export default defineConfig({ projectName: 'acme-shop', region: 'us-east-1' }, ({ stage }) => {
  const isProd = stage === 'production';

  const mainDb = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('mainDb', 'password') },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: isProd ? 'db.t4g.medium' : 'db.t4g.micro', multiAz: isProd }
    }),
    accessibility: { accessibilityMode: 'scoping-workloads-in-vpc' }
  });

  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: isProd ? 1 : 0.25, memory: isProd ? 2048 : 512 },
    connectTo: [mainDb]
  });

  return { resources: { api, mainDb } };
});
```


`connectTo: [mainDb]` opens port 5432 in `mainDb`'s security group for `api` only and injects `STP_MAIN_DB_CONNECTION_STRING` into the container. Because `projectName` and `region` are declared in `defineConfig`, deploying takes one command: `npx stacktape deploy --stage production`.

## Do I need a Stacktape account?

No. The CLI is open source (MIT) and deploys straight to AWS using your own credentials, from your laptop or CI (such as GitHub Actions with AWS OIDC), with no spend cap or seat limit.

Add the optional **Stacktape Console** when your team wants Git push deploys and sleeping PR previews, shared deploy history, AWS cost dashboards and budgets, error tracking and incidents, nightly vulnerability scans, or organization guardrails. `stacktape connect` brings running stacks into the Console without redeploying or renaming anything, and `stacktape logout` returns to account-free mode without changing AWS.

AWS bills your infrastructure directly, so AWS credits apply. The Console is **free up to $200/month** of managed AWS spend per organization (no credit card, unlimited seats); above that, Flexible charges 29% down to 19% of managed AWS spend, never per seat. Crossing $200 never stops running apps: your first overage starts a 7-day grace period, and rollback and delete always keep working. See [Billing and subscription](/stacktape-console/billing-and-subscription).

**What data leaves your AWS account:** App data, full logs, secrets, build artifacts and dependency inventories stay in your AWS account. When connected, the Console stores error summaries (with sensitive values such as tokens and passwords masked first), metrics and uptime check results, security findings, deploy history and cost data. Enterprise runs a single-tenant Console in your AWS account. See [Use the CLI without an account](/cli/open-source-cli) for the full CLI vs. Console breakdown and telemetry opt-out.

## Where to go next


- **[Quickstart](/getting-started/quickstart)** Run `npx stacktape init`, review the proposed AWS setup and monthly estimate, deploy a stage, and delete it cleanly.
- **[How Stacktape works](/getting-started/how-stacktape-works)** Projects, stages, CloudFormation stacks, and what belongs to the open-source CLI vs. the optional Console.
- **[AWS credentials](/getting-started/aws-credentials)** Connect an existing AWS profile, IAM Identity Center (SSO), or access keys, and fix credential errors.
- **[Configure your stack](/getting-started/configure-your-stack)** Read and edit `stacktape.ts`, wire resources with `connectTo`, and branch sizing per stage.
- **[Develop and redeploy](/getting-started/develop-and-redeploy)** Push code-only updates in seconds, inspect logs, and run containers and databases locally with `stacktape dev`.
- **[Deploy from Git and CI](/getting-started/ci-cd)** Set up Git push deploys and sleeping PR previews in the Console, or deploy from your own CI using AWS OIDC.
- **[Going to production](/getting-started/going-to-production)** Pre-launch checklist: private databases, deletion locks, secrets, custom domains, alarms, budgets, and guardrails.
- **[Starter projects](/getting-started/starter-projects)** Scaffold a working Next.js, Hono, FastAPI, Django, or SvelteKit stack with `init --starter-id`.

Also:

- **[Using with AI](/using-with-ai/overview)** Connect Claude Code, Codex, Cursor, or four other agents with `stacktape mcp add` and local dev agent mode.
- **[Upgrading from v3](/deployment-and-lifecycle/upgrading-from-v3)** Breaking config renames, CLI changes, and step-by-step migration from Stacktape v3.7.
