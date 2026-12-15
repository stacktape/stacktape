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
- [Set up with your coding agent](/getting-started/coding-agent)


## What Stacktape does

<div className="stp-points stp-wide">

- **[Optimal AWS infrastructure](/configuration/resources)**

  Declare services and databases in one file; Stacktape wires VPCs, IAM roles, HTTPS routing, and logs into plain CloudFormation you can override or extend with AWS CDK.

- **[Fast deployments and CI](/deployment-and-lifecycle/deploying-stacks)**

  Code-only deploys skip CloudFormation for Lambda functions and ECS containers, with built-in Git push deploys and sleeping PR previews.

- **[Cost optimization](/managing-costs/overview)**

  Get exact config edits that cut your AWS bill from 14 days of usage, plus non-production stages that sleep when idle.

- **[Observability and incidents](/observability/overview)**

  Read AWS logs, metrics, traces, and errors in one place, and gather incident context for your team or coding agent.

- **[Local dev that mirrors AWS](/local-development/dev-mode-overview)**

  Run containers, frontends, and supported databases locally while connected to your real AWS services.

- **[Built for coding agents](/using-with-ai/overview)**

  Connect Claude Code, Codex, Cursor, or other agents with a compact MCP server, structured JSON output, and background dev mode.

- **[Security and guardrails](/guardrails/overview)**

  Enforce organization guardrails before deploy, and scan stacks and dependencies on every deploy and nightly.

- **[Your AWS account, no lock-in](/without-an-account/overview)**

  Everything runs in your AWS account, AWS bills you directly (credits apply), and the MIT-licensed CLI keeps working without a Stacktape account.

</div>

## How it works

Keep one typed `stacktape.ts` beside your app code. `stacktape deploy` builds your code, uploads artifacts, and deploys a standard CloudFormation stack to your AWS account.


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


`connectTo: [mainDb]` opens port 5432 to `api` only and injects `STP_MAIN_DB_CONNECTION_STRING`. Deploy any stage with `npx stacktape deploy --stage production`.
