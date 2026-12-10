# Security and compliance

Stacktape has no SOC 2, ISO 27001 or other certification, and no third party has run a penetration test or security assessment. This page answers the questions of a typical vendor security questionnaire instead. Each answer says what is true today, including what is missing. It does not cover every questionnaire topic yet.

The answers were last checked on **9 December 2026**, against the source code, the repository settings and the live services.

To report a vulnerability privately, use [GitHub security advisories](https://github.com/stacktape/stacktape/security/advisories/new).

## Deployment models

- **Open-source CLI, no account.** The MIT-licensed CLI runs on your machine or in your CI and deploys to your AWS account with your own AWS credentials. Stacktape hosts nothing for you.
- **Hosted Console.** The shared, multi-tenant Console at console.stacktape.com. It runs in Stacktape's AWS account in `eu-west-1` (Ireland) and connects to your AWS account through an IAM role.
- **Enterprise single-tenant Console.** The [Enterprise plan](/stacktape-console/billing-and-subscription#enterprise-plan) runs a single-tenant Console in your own AWS account and region. It is set up per customer, by agreement, and has not been delivered to a customer yet.

Yes, Partly and No describe the hosted Console unless a row says otherwise. "By agreement" marks what the Enterprise single-tenant Console changes.

## What stays in your AWS account and what Stacktape holds

With the CLI and no account, the Console holds none of this data. The right-hand column applies to the hosted Console.

| Data | In your AWS account | Held by the hosted Console |
| --- | --- | --- |
| Application data, databases, files | Yes | No |
| Application logs | Yes | Not stored. The Console shows them with 15-minute credentials. A stored error includes a short, masked log excerpt. |
| Secrets (`$Secret`, Secrets Manager) | Yes | Not stored. The Console reads and writes them from your browser. See [Secrets](#secrets) for older records. |
| Source code | Yes. Builds run on runners in your account. | Not stored. Single files are read from your Git provider on demand. An AI-proposed fix is kept as a diff until its pull request exists. |
| Git webhook payloads | No | Kept 30 days. They include commit messages and author names and emails. |
| Build artifacts, images, dependency inventories | Yes | Not stored. Inventories are read into memory. The findings and counts are stored. |
| CloudFormation templates and configuration | Yes | Not stored. They are read live. The Console keeps the config path and a hash. |
| CloudTrail events | Yes | Not stored. They are read live, up to 90 days back. |
| Error events | No | Stored: message, stack trace and log excerpt, all masked. The newest 100 samples of each error are kept. |
| Incidents, alerts and uptime results | No | Stored. Incidents are kept indefinitely. |
| Deploy history | No | Stored: command, stack, stage, region, AWS account ID, access key ID, Git commit and commit message. |
| Cost and Usage Reports | Yes | Stored with no expiry, together with the cost data derived from them. |
| Security findings | No | Stored |
| AI incident briefings | No | Stored and not deleted: the masked evidence sent to the model, and its answer. |
| Users, teams, sessions, billing | No | Stored, including session IP address and user agent. Card data stays with Paddle. |
| Credentials you connect (Git, Slack, AI provider) | No | Stored in Stacktape's AWS account. See [Secrets](#secrets). |
| Access to your AWS account | An IAM role you create | No long-lived AWS keys. The Console assumes the role for each task. |

## Company and assurance

| Question | Answer | Details |
| --- | --- | --- |
| Does Stacktape hold SOC 2, ISO 27001 or another certification? | No | No certification or attestation of any kind. |
| Has a third party run a penetration test or security assessment? | No | None has been run. |
| Do the privacy policy and terms describe current practice? | No | Both date from 2023. The list of vendors and some statements are out of date. |
| Can Stacktape sign a data processing agreement with standard contractual clauses? | No | No DPA exists today. |

## Data handling and location

| Question | Answer | Details |
| --- | --- | --- |
| Is Console data stored in one named region? | Yes | AWS `eu-west-1` (Ireland), in Stacktape's AWS account. Some third parties process data elsewhere (see [Subprocessors](#subprocessors)). Enterprise: by agreement. |
| Does your application data stay in your AWS account? | Partly | Databases, files and full logs stay. Error events with a log excerpt, alarm events, uptime results and Cost and Usage Reports leave it. CLI without an account: Yes. Enterprise: by agreement. |
| Is sensitive text removed before data leaves your account? | Partly | Known secret shapes, emails, IP addresses and card numbers are masked twice. Secrets in formats the rules don't recognize can be stored. |
| Does your source code stay in your account? | Partly | Builds run in your account, and single files read through the Git provider are not stored. Webhook payloads and AI-proposed diffs are stored as described above. CLI without an account: Yes. |
| Can the CLI be used without sending data to Stacktape? | Partly | Without an account, it sends one usage event per command with fixed fields and a random install ID, but no names, paths or config. It is off in CI and with `STP_DISABLE_TELEMETRY=1` or `DO_NOT_TRACK=1`. The version and notice check has no off switch but sends no identifying data. |
| Is CLI usage data anonymous when you are signed in? | No | Events and crash reports are linked to your user ID, email and name, with error text masked. They are also sent from CI unless the opt-out variable is set. |
| Is your data kept away from AI providers unless you connect one? | Yes | AI features call a provider such as Anthropic, OpenAI or xAI only with a key or sign-in you connect. [Incident AI](/observability/incident-ai#what-leaves-your-aws-account) lists what each feature sends. Investigate and Fix runs send your source code. |
| Can the Console run single-tenant in your AWS account and region? | By agreement | On the Enterprise plan. Not yet delivered to a customer. |

## Access to your AWS account

With the CLI and no account, these questions do not apply: the CLI uses your own AWS credentials, and Stacktape has no role in your account. See [AWS permissions](/stacktape-console/aws-permissions) for how the connection works.

| Question | Answer | Details |
| --- | --- | --- |
| Does Stacktape avoid long-lived AWS keys? | Yes | You create an IAM role with a CloudFormation stack. The Console assumes it with temporary credentials and stores no AWS keys. Enterprise: by agreement. |
| Does the role have least privilege? | No | The role has the AWS managed `AdministratorAccess` policy. A read-only mode exists, but the Console does not offer it, and it blocks deploys. |
| Is the role's trust limited to one named Stacktape role? | No | The role trusts Stacktape's AWS account and requires an external ID that is unique to your connection. |
| Are sessions short and narrowed to the task? | Partly | Browser sessions last 15 minutes and are limited to the task. Deploys and the CLI use the full role with credentials that expire after an hour and can be renewed. |
| Is Stacktape staff use of the role controlled and logged? | No | There is no formal approval and logging process for staff use yet. |
| Can you see in CloudTrail which person caused an action? | Partly | Actions of a Console user carry that user's ID. Not all other actions name a person. |
| Can you revoke access at any time? | Yes | Delete the connection stack, or disconnect the account in the Console. Service control policies can restrict the role further. |
| Are deploy runners in your account limited? | Partly | The runner machine's own role allows only what the runner needs. Deploys run with credentials issued through a 12-hour deployment token. |
| Is the connection limited to the IAM role? | No | Stacktape's account can also read and write the Cost and Usage Report bucket the stack creates. The stack notifies Stacktape when it is created and when a new report arrives. |

## Authentication and access control

| Question | Answer | Details |
| --- | --- | --- |
| Does the Console support SSO (SAML, OIDC) and SCIM, and can SSO be enforced? | Yes | On the Flexible and Enterprise plans, not on Free. Owners are exempt from enforcement, and existing API keys keep working. |
| Is multi-factor authentication available? | Yes | Authenticator apps (TOTP) with backup codes, and passkeys. |
| Can an organization require MFA for every member? | Partly | Yes on every plan, but a Google or GitHub sign-in counts as the second factor. Existing API keys and CLI sessions keep working after the rule is turned on. |
| Are passwords protected against guessing and reuse? | Partly | 8 to 128 characters, checked against known breached passwords, hashed with scrypt. Sign-in attempts are rate-limited, but there is no account lockout. |
| Is access role-based? | Yes | Owner, Admin, Developer and Viewer, with Developers and Viewers limited to chosen projects and AWS accounts. No custom roles. Only Owners and Admins can delete production stages. |
| Are sessions time-limited and revocable? | Partly | Sessions last 30 days and extend with use. Users can end their sessions at any time. |
| Are API keys hashed, scoped and time-limited? | Partly | New keys are stored as a keyed hash and expire within 365 days, with optional scopes. Not all older keys meet this yet. |
| Is the API protected by rate limits or a firewall? | Partly | Sign-in and sign-up endpoints are rate-limited. This does not cover the whole API yet. |

## Encryption

| Question | Answer | Details |
| --- | --- | --- |
| Do all public endpoints use TLS? | Yes | The Console and its API require TLS 1.2 or later. |
| Do they send HSTS headers? | No | Not configured. |
| Is data encrypted inside Stacktape's network? | Partly | The application connects to the database over verified TLS. Not every internal connection is encrypted. |
| Is data encrypted at rest? | Yes | The database, file storage, object storage and secret stores use AWS-managed keys. |
| Can customers use their own encryption keys? | No | No customer-managed keys are used. |

## Secrets

| Question | Answer | Details |
| --- | --- | --- |
| Do your application secrets stay in your AWS account? | Yes | `$Secret` values live in Secrets Manager in your account, and templates hold only references. This applies to every deployment model. |
| Are secret values kept out of deployed workload configuration? | Partly | Values used in Lambda environment variables or container `environment` are resolved into the function or task definition. Container `secrets` keep only a reference. |
| Does the Console avoid storing your secret values? | Partly | The current version does not store them. Records from before v4 can contain some. |
| Are credentials you connect to the Console kept in a secret store? | Partly | Git, Slack and AI provider credentials are in AWS Secrets Manager. Credentials of some older alert channels are not yet. |
| Are Stacktape's own secrets kept in managed stores and out of source code? | Partly | Most are in encrypted AWS stores, and a secret scan runs before commits and in CI. Not all of them meet this yet. |
| Does Stacktape rotate application secrets automatically? | No | Stacktape configures no secret rotation. |

## Tenant isolation

The Enterprise single-tenant Console changes these answers: by agreement.

| Question | Answer | Details |
| --- | --- | --- |
| Is each customer's data separated from other customers? | Partly | All customers share one database. The application checks the organization on each request. The database does not enforce the separation itself. |
| Is tenant isolation tested? | Partly | Tests with two tenants cover every API surface and every Console action. They run before releases, not on every change. |
| Is access to each customer's AWS account isolated? | Partly | Each request uses only the connection of its own organization. The application enforces this, not separate IAM identities per customer. |

## Logging and audit

| Question | Answer | Details |
| --- | --- | --- |
| Is there an audit log of user and admin actions? | Yes | On every plan, kept 400 days: members, roles, API keys, AWS accounts, secrets (names only), SSO and more, including refused attempts. Only Owners and Admins can read it. |
| Are sign-ins and IP addresses in the audit log? | No | Sign-ins are not recorded, and audit events carry no IP address or user agent. |
| Can the audit log go to your SIEM? | Partly | Export to CSV or JSON, up to 50,000 rows at a time. There is no API or streaming. |
| Is the audit log tamper-resistant? | No | It has no separate tamper protection. |
| Can you see AWS API activity in your account? | Yes | The Console shows your CloudTrail events live, up to 90 days back, without copying them. |

## Subprocessors

| Question | Answer | Details |
| --- | --- | --- |
| Does the privacy policy list the current subprocessors? | No | Its list is out of date. The third parties found in the code are listed below. |
| Is personal data kept out of sales and marketing tools? | No | New sign-ups' email and name go to Apollo.io and are added to an email sequence. |
| Is customer data kept out of Stacktape's internal chat? | No | Stacktape's Slack receives sign-ups and failed deploys, with the organization name, error description and command arguments. |
| Is product analytics limited? | Partly | PostHog in the EU, with session recording and autocapture off in the Console. The Console identifies users by email and name. |

Third parties found in the code:

| Party | Purpose | Data it receives |
| --- | --- | --- |
| Amazon Web Services | Hosting and email | All Console data, in `eu-west-1` |
| PostHog (EU) | Product analytics and error tracking | Console and signed-in CLI usage with user ID, email and name; anonymous CLI usage; docs visits |
| Paddle | Billing | Billing contact and payment details |
| Apollo.io | Sales outreach | New sign-ups' email and name |
| Slack | Stacktape's own notifications; the optional Slack app | Sign-ups and failed deploys; alerts you route to your workspace |
| GitHub, GitLab, Bitbucket | Git integration and sign-in | Repository metadata and files you allow |
| Google | Sign-in | Standard OAuth sign-in |
| OSV.dev | Vulnerability lookups | Package names and versions |
| Have I Been Pwned | Breached-password check | The first five characters of a password hash |
| Cal.com | Booking calls, when used | What you enter |
| Plausible, Algolia | Website analytics, docs search | Website and docs visits |
| Anthropic, OpenAI, xAI | AI features, only with your own key or sign-in | Masked incident evidence, and your source code for Investigate and Fix runs, under your account |

## Backups, retention and deletion

| Question | Answer | Details |
| --- | --- | --- |
| Is Console data backed up? | Partly | Daily database backups with point-in-time restore. Retention is short, and there is no copy in another region or account. |
| Is the Console database protected against accidental deletion? | No | Deletion protection is not turned on yet. |
| Is there a retention period for every kind of data? | Partly | Audit events 400 days, webhook payloads 30 days, uptime results up to 90 days. Incidents, AI briefings, deploy history, cost data and copied cost reports have no limit. |
| Can a user delete their own account? | No | Users email support, and the deletion is done by hand. |
| Does deleting an organization delete its data? | Partly | It revokes keys and removes members. Projects, incidents, errors, cost data, deploy history and billing records remain. |

## Secure development and releases

| Question | Answer | Details |
| --- | --- | --- |
| Does every change need a review before merge? | No | Reviews are used but not required. |
| Must CI pass before merge? | No | CI runs on every pull request and on `main`, but a pass is not required. |
| Is the main branch protected? | Partly | Force-pushes to the public repository's main branch are blocked. Protection does not cover everything yet. |
| Is code scanned for security flaws? | No | Lint, type checks and tests run in CI, but no static security analysis. |
| Do CLI releases go through one controlled path without long-lived tokens? | Yes | Stable releases run from `main` in one workflow, with checks first. npm, PyPI and AWS authenticate through GitHub OIDC. |
| Does a second person approve releases and production deploys? | No | A second approval is not required. |
| Can you verify what you install? | Partly | The npm package has SLSA provenance, and every installer checks a published SHA-256 checksum. PyPI packages have no attestations, binaries are not code-signed, and there is no SBOM for the CLI. |
| Is third-party code deployed into your account pinned and verified? | Partly | Downloaded tools and runner-image components are pinned by checksum. Not every other component is yet. |
| Is production separated from development? | No | They are separate stages, but they do not have separate AWS accounts. |

## Vulnerability management

| Question | Answer | Details |
| --- | --- | --- |
| Is there a way to report vulnerabilities privately? | Yes | Through [GitHub security advisories](https://github.com/stacktape/stacktape/security/advisories/new). There is no `security.txt` and no security email address. |
| Does Stacktape commit to response and fix times, with safe harbor or a bug bounty? | No | The security policy promises acknowledgement, updates and credit, but no times. There is no safe-harbor statement and no bug bounty. |
| Does Stacktape get automated alerts for vulnerable dependencies? | No | Automated dependency alerts are not turned on yet. |
| Are Stacktape's own deployed images scanned and the results reviewed? | Partly | Images are scanned on push. There is no regular review of the results. |
| Does Stacktape scan customers' deployments? | Yes | Every signed-in deploy checks the configuration and records a dependency inventory. The Console grades it against OSV.dev after the deploy and every night. |

## Operations, availability and incident response

| Question | Answer | Details |
| --- | --- | --- |
| Is the Console highly available? | No | It does not run redundantly across availability zones. |
| Are there recovery targets (RPO, RTO)? | No | None are defined. |
| Is there an SLA or a status page? | No | No plan, including Enterprise, has an uptime commitment, and there is no status page. |
| Is the Console monitored, with someone on call? | Partly | Errors go to error tracking, and some parts have alarms. Monitoring does not cover the whole Console, and there is no on-call rota. |

## Internal access

| Question | Answer | Details |
| --- | --- | --- |
| Is staff access to production data controlled? | Partly | Staff sign in to AWS through single sign-on. Access does not need a second person's approval. |

## What Stacktape sets up in your AWS account

These are the defaults of the CLI, so they apply to every deployment model. Each row names the setting that changes it, if one exists.

| Question | Answer | Details |
| --- | --- | --- |
| Are databases private by default? | No | Relational databases can be reached from the internet, with a password. Set `accessibility.accessibilityMode` to `vpc` to make them private. |
| Do buckets block public access? | No | Buckets are private unless you make them public, but Stacktape does not turn on S3 Block Public Access for them. Your account-level block still applies. |
| Is data encrypted at rest by default? | Partly | Relational databases, Aurora, EFS and Redis are encrypted. S3, DynamoDB and SQS are encrypted by AWS. SNS topics are not, and OpenSearch and EC2 disks depend on AWS or account defaults. Customer-managed keys exist only for Kinesis and Aurora DSQL. |
| Is data encrypted in transit by default? | Partly | HTTPS redirects, TLS 1.2 or later on load balancers and CDNs with your domain, and TLS for Redis. TLS is not required for every database connection. |
| Do workloads run in private networks by default? | No | Containers run in public subnets with public IPs and accept traffic only from their load balancer or API gateway. Set `usePrivateSubnetsWithNAT` to change that. Lambda functions join the VPC with `joinDefaultVpc`. |
| Does each workload get its own least-privilege role? | Partly | Each function and container gets its own role, and `connectTo` grants access to the named resource only. Some generated policies use wider actions or all resources. |
| Are backups and deletion protection on by default? | No | Database backups are kept 1 day, and DynamoDB, EFS and Redis backups are off. Deleting a database never takes a final snapshot. Set `automatedBackupRetentionDays`, `deletionProtection`, `enablePointInTimeRecovery` or `backupEnabled`. |
| Are logs kept? | Partly | Application logs are kept 90 days (`logging.retentionDays`), and HTTP API and database logs are on. Load balancer, CDN, S3 and VPC flow logs are not available. |
| Does Stacktape turn on account security services or a firewall? | No | No CloudTrail trail, GuardDuty, Security Hub, Inspector or AWS Config is created. A web application firewall is available as the `web-app-firewall` resource. |
| Are images and dependencies checked? | Partly | Container images are scanned on push, and every deploy reports risky settings such as a public database. Dependencies are checked only when you use the Console. |
