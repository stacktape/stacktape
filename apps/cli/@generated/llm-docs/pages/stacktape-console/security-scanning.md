# Security scanning

Every deploy with Stacktape 4+ automatically checks your stack's configuration for risky settings and inventories its packages for known vulnerabilities. Open the **Security** section in the Console sidebar to see what to fix, which packages are vulnerable, and what the internet can reach.

Scanning only reports—it never blocks a deploy, even on a critical finding, and adds no AWS resources to your stack. To block deploys that violate a rule, turn on a [guardrail](/guardrails/overview) directly from a finding or on **Guardrails** (`/guardrails`).


## What is checked

Each connected AWS account runs both checks by default (Owners and Admins can toggle either check per account in **Security** → **Settings**).

### Configuration checks

Evaluated by the CLI during deploy with no noticeable delay (and locally via `stacktape validate`, which also previews production-only rules):

| Finding | Severity | Notes |
|---|---|---|
| Secret stored as a plain environment variable | Critical | Credential-like value in `environment` |
| Database reachable from the internet | High; low outside production | Guardrail: **Keep SQL and OpenSearch private** |
| IAM statement allows every action | High | |
| Production database without deletion protection | Medium | Production only. Guardrail: **Protect databases from deletion** |
| Production data store without backups | Medium | Production only. Guardrail: **Require recoverable data stores** |
| Public load balancer without a WAF | Medium; low outside production | Guardrail: **Require WAF on application load balancers** |
| Bucket readable or writable by anyone | Medium | |
| IAM statement grants a whole service on `*` | Medium | For example `s3:*` on `*` |
| Production stack without termination protection | Low | Production only. Guardrail: **Protect stacks from deletion** |
| Production container service runs a single instance | Low | Production only. Guardrail: **Require two container instances** |
| Queue without a dead-letter queue | Low; info outside production | Guardrail: **Require dead-letter queue** |

### Package (dependency) checks

During deploy, the CLI uses Trivy (downloaded once, ~50 MB) to build a CycloneDX package list from your lockfiles and any container images rebuilt during that deploy (unchanged images keep their previous list) and saves it to your stack's deployment S3 bucket.

After deploy—and again every night—the Console reads that list via your AWS connection, checks packages against [OSV.dev](https://osv.dev), and stores only matched vulnerabilities. New advisories show up without redeploying. Package checks run only while **Configuration** checks are on.


> Picture: How a deploy is checked. 1: stacktape deploy checks the configuration. 2: it sends the findings to Stacktape, without secret values. 3: it saves the package list to the deployment bucket in your AWS account. 4: Stacktape reads the list. 5: it asks OSV.dev about the packages and 6: gets the known vulnerabilities. Every night, 7: it checks the same list again, so new advisories show up without a deploy.


## The Security pages

Open **Security** in the Console sidebar:

- **Overview (`/security`)**: top KPI strip (**Fix now** for critical/high, **Fix when you can** for medium/low, **Stacks scanned**, and average **Security score**). Switch between four views:
  - **All fixes**: every open configuration finding and vulnerable package, worst first, grouped across stages of a project.
  - **Configuration**: configuration findings and plain-text secrets.
  - **Packages**: vulnerable dependencies with affected workloads and the version to upgrade to.
  - **By stack**: one row per scanned stack with its **Score** (starts at 100; −25 per critical, −10 high, −3 medium, −1 low; ignored excluded), **Configuration**, and **Packages** status (**None open**, **Check pending**, **Check delayed**, **Check failed**, **Off**, or **Not checked**), plus any **deployed stacks not scanned yet** below.
- **Exposure (`/security/exposure`)**: lists every internet-reachable resource (public endpoints and firewall status, databases, and public buckets) alongside any open findings on each.
- **Guardrails (`/guardrails`)**: rules checked by the CLI during deploy.
- **Settings (`/security/settings`)**: per-account **Configuration** and **Packages** switches, stage config snippet, connected security alert channels, and active guardrail count.

Click any finding to see **Status**, **How to fix it** (with TypeScript/YAML snippet and **Copy for coding agent**), and **About this finding** (resource/package, advisory link to OSV.dev, CVSS rating, and guardrail status).

## Finding lifecycle and stage types

Configuration findings appear right after deploy; package vulnerabilities appear a few minutes later (failed checks retry automatically).

- **Open**: found in the latest deploy or package check.
- **Resolved**: fixed in a later deploy/check (reopens automatically if the problem returns). For resolved secret findings, click **Mark revoked** once you rotate the credential with its provider.
- **Ignored**: risk accepted via **Ignore** (optional reason visible to the org) until someone clicks **Reopen**—or until it returns after resolving or its severity rises to High/Critical (for example when a stage becomes production).

A stage is treated as **production** if (in order): `stackConfig.stageType` is `production`, it was created as a production stage in the Console, or its name matches `prod`, `production`, `prd`, or `live` (including numbered variants like `prod2`).

## Choosing what is scanned

### Per AWS account (Console)

Open **Security** → **Settings** (`/security/settings`). Under **What is checked**, Owners and Admins toggle **Configuration** and **Packages** per connected account. Both are on for newly connected accounts. Turning **Packages** off also stops nightly re-checks (re-enabling resumes within an hour without a deploy); existing findings stay visible.

### Per stack or stage (config)

Limit scanning in `stacktape.ts` or YAML with `deploymentConfig.securityScanning`:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({ entryfilePath: 'src/api.ts' })
  });

  return {
    deploymentConfig: {
      securityScanning: {
        enabled: true, // Set to false to turn off scanning for this stack.
        stages: ['production'] // Omit or leave empty for every stage. Names must match exactly.
      }
    },
    resources: {
      api
    }
  };
});
```


**Precedence**: the AWS account's **Configuration** switch in the Console wins first (if off, nothing scans). Next `enabled: false`, then `stages`, then both checks run unless **Packages** is off for the account. The deploy output prints the reason whenever scanning is skipped.

## Fixing findings and enforcing guardrails

- **Configuration findings**: apply the snippet under **How to fix it** (or click **Copy for coding agent**) and deploy.
- **Secrets in environment variables**: move the value to [`stacktape secret set`](/configuration/secrets) with `$Secret('...')`, deploy, rotate the leaked credential, and click **Mark revoked** on the resolved finding.
- **Vulnerabilities**: upgrade to a version under **Fixed in** in your lockfile or container image and deploy.

### Blocking deploys with a guardrail

When a finding maps to a guardrail, Owners and Admins can open the finding's action menu and click **Turn on guardrail**, pick the stage scope (**Every stage** or **Production stages**), and confirm after reviewing which stacks would fail. Ignoring a finding does **not** bypass an active guardrail. See [Security and data protection guardrails](/guardrails/security-and-data-protection).

## Notifications and permissions

Add an alert rule for **New critical or high security findings** on an [alert channel](/observability/alert-channels) (included by default on new Slack channels). **When a check finds a problem** on **Security settings** lists active channels and guardrails.

| Action | Permission | Roles |
|---|---|---|
| View Security pages | `security:view` | Owner, Admin, Developer, Viewer |
| Ignore / reopen findings, mark secrets revoked | `security:manage` | Owner, Admin, Developer |
| Toggle account checks, turn on guardrails | `org:manage-guardrails` | Owner, Admin |

Project-scoped members see only stacks of their assigned projects.

## What leaves your AWS account

The CLI sends one report per deploy containing:

- **Configuration findings**: rule ID, severity, title, message, fix description, resource name/type, stable finding ID, and rule metadata (database accessibility mode, IAM statement index/actions, or for secrets: credential type, variable name, and location). **Secret values and source code are never sent.**
- **Exposure entries**: resource name/type, reachability, and firewall status.
- **Package list pointer**: S3 bucket, object key, SHA-256 hash, size, format, package count, scanner version, and per-workload name, scan method, package count, and image digest.
- **Report metadata**: deployment ID, rule catalog version, and Stacktape version.

The CycloneDX package list stays in your deployment S3 bucket. To check vulnerabilities, the Console reads it into memory via your AWS connection, sends only package names and versions to OSV.dev, and stores only matched vulnerabilities.

## Related pages

- [Guardrails overview](/guardrails/overview)
- [Stages and environments](/configuration/stages-and-environments)
- [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)
- [Console overview](/stacktape-console/console-overview)
