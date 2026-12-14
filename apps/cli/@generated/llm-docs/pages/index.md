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


### Exact config edits that cut your AWS bill

Cost dashboards show charts. Stacktape gives your team the exact config edit that safely cuts your AWS bill. [`stacktape cost`](/cli/cost) checks 14 days of usage on deployed stages and lists edits with estimated savings. It excludes “up to” amounts from the total. Your team can subscribe to a weekly report in the Console. Staging and preview stages can also [sleep](/managing-costs/sleeping-stages) outside working hours or while nobody uses them.

[Managing costs](/managing-costs/overview)


### Your AWS account, no lock-in

Your uptime shouldn't depend on ours: traffic goes straight to AWS and AWS bills you directly, so your credits apply. Everything runs as plain CloudFormation deployed by an MIT-licensed CLI, and your stacks keep running if you disconnect the Console or stop using Stacktape.

[Use the CLI without an account](/cli/open-source-cli)


## How it works

You keep one typed `stacktape.ts` file beside your application code. In this example, `stacktape deploy` builds the container image, pushes it to ECR and creates the CloudFormation stack in your AWS account.


> Picture: your repository holds the app code (`src/server.ts`) and `stacktape.ts`, which declares `api` (a web service with `connectTo: [mainDb]`) and `mainDb` (Postgres 16). `stacktape deploy`, run with your AWS credentials, creates the CloudFormation stack `acme-shop-production` in your AWS account: users reach `api` over HTTPS through an HTTP API and a VPC link, and `api` connects to `mainDb` inside the VPC. The stack also holds the ECS cluster and service, IAM roles, security groups and CloudWatch logs.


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

No. The MIT-licensed CLI has no spend cap or seat limit. Deploy with your AWS credentials from your laptop or CI (including GitHub Actions with AWS OIDC). The optional **Stacktape Console** adds Git push deploys, sleeping PR previews, shared deploy history, AWS cost dashboards and budgets, error tracking and incidents, nightly vulnerability scans, or organization guardrails. `stacktape connect` imports stacks without redeploying or renaming them. To return to account-free mode without changing AWS, run `stacktape logout` and unset `STACKTAPE_API_KEY` if set. The Console is **free up to $200/month** of managed AWS spend per organization (no credit card, unlimited seats). The first overage starts a one-time 7-day grace period that ends at month’s end if sooner. After that, new signed-in deploys pause while you’re over the limit. Running apps, rollbacks and deletes are unaffected. The [Flexible plan](/stacktape-console/billing-and-subscription) charges 29% down to 19% of the whole month’s managed spend, never per seat.

For AWS workloads, app data, full logs, secrets and build artifacts stay in your account. The Console reads dependency inventories for vulnerability scans without storing them. It stores error summaries and log excerpts with recognized tokens and passwords masked, metrics and uptime results, security findings, deploy history and cost data. Enterprise runs a single-tenant Console in your AWS account. See [Use the CLI without an account](/cli/open-source-cli) for the full CLI vs. Console breakdown and telemetry opt-out.

## Where to go next


- **[Quickstart](/getting-started/quickstart)** Run `npx stacktape init`, review the proposed AWS setup and monthly estimate, deploy a stage, and delete it cleanly.
- **[How Stacktape works](/getting-started/how-stacktape-works)** Projects, stages, CloudFormation stacks, and what belongs to the open-source CLI vs. the optional Console.
- **[Starter projects](/getting-started/starter-projects)** Scaffold a working Next.js, Hono, FastAPI, Django, or SvelteKit stack with `init --starter-id`.
- **[Using with AI](/using-with-ai/overview)** Connect Claude Code, Codex, Cursor, or four other agents with `stacktape mcp add` and local dev agent mode.

Migrating an existing stack? See [Upgrading from v3](/deployment-and-lifecycle/upgrading-from-v3) for breaking config renames, CLI changes, and step-by-step migration from Stacktape v3.7.
