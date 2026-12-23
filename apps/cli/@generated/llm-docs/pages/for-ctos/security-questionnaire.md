# Security questionnaire

These are our answers to the questions a vendor security review usually asks, checked on 15 December 2026. Every answer has an ID you can cite. Missing a question? Email [support@stacktape.com](mailto:support@stacktape.com).

`Yes`, `No`, and `Partly` describe the Console unless a row mentions the CLI without an account. `By agreement` marks what the [Single-tenant Console](/for-ctos/single-tenant-console) changes. For the full data inventory see [What leaves your AWS account](/for-ctos/what-leaves-your-aws-account); for default AWS resource settings see [Who is responsible for what](/for-ctos/shared-responsibility).

## Company and assurance

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| ORG1 | Does Stacktape hold SOC 2, ISO 27001, or another certification? | No | No certification or attestation of any kind. |
| ORG2 | Has a third party run a penetration test or security assessment? | No | No third-party penetration test or security assessment has been run. |
| ORG3 | Do the terms and privacy policy reflect current practice? | Yes | Stacktape s.r.o. (Slovakia, Slovak law). Both were updated 11 December 2026; the policy already describes CLI telemetry shipping in the next CLI release. |
| ORG4 | Can Stacktape sign a DPA with standard contractual clauses? | Yes | Processor terms and customer audit rights are in our [Terms of Use](https://stacktape.com/terms-of-use). Email support@stacktape.com for a signed DPA and the transfer safeguards that apply. |
| ORG5 | Is customer content used to train AI models? | No | Our terms state that we do not use your content to train AI models. |

## Data handling and location

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| DATA1 | Is Console data stored in one named region? | Partly | The Console and its database run in AWS Ireland (`eu-west-1`). Product analytics runs in the EU; some other recipients are in the US or UK. |
| DATA2 | Does application data stay in your AWS account? | Partly | Databases, files, and full logs are stored only there. Masked errors, alarm events, uptime results, cost report copies, and Git events leave it. CLI without an account: Yes. |
| DATA3 | Is sensitive text removed before error data leaves your account? | Partly | Known secret formats, email usernames, IP addresses, and card numbers are masked in your account and again on arrival. Names, phone numbers, and unknown formats can get through. |
| DATA4 | Does source code stay in your AWS account? | Partly | Builds run on runners in your account, and single Git files are read on demand. Git webhook payloads (30 days) and AI-proposed fixes without a pull request are stored. |
| DATA5 | Can the CLI run without sending telemetry, and is it anonymous? | Partly | Set `STP_DISABLE_TELEMETRY=1` or `DO_NOT_TRACK=1` (also off in CI without an account). Signed-in telemetry links to your user and organization; the version check has no off switch. |
| DATA6 | Is data kept from AI providers unless you connect one? | Yes | AI features call a provider only with a key or sign-in you connect. Investigate and Fix runs can send unmasked source code and command output. |
| DATA7 | Can the Console run single-tenant in your AWS account? | By agreement | Offered on Enterprise, set up with you by agreement. See [Single-tenant Console](/for-ctos/single-tenant-console). |
| DATA8 | Is a sub-processor list published with advance notice? | Yes | Published in our [Privacy Policy](https://stacktape.com/privacy-policy) and on [What leaves your AWS account](/for-ctos/what-leaves-your-aws-account). We email Owners 30 days before adding one; sign-ups don't go to sales tools. |
| DATA9 | Is customer data kept out of Stacktape's internal chat? | No | Failed deploys send our team a Slack message with your organization, project, region, the email of the person who deployed, and a shortened masked error excerpt. Command arguments aren't sent. |
| DATA10 | Is product analytics limited? | Partly | PostHog runs in the EU with session recording and autocapture off. Signed-in Console users are identified by name and email. |

## Access to your AWS account

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| AWS1 | Does Stacktape avoid long-lived AWS keys? | Yes | A CloudFormation stack creates an IAM role, and the Console assumes it with temporary STS credentials. CLI without an account uses your own AWS credentials. |
| AWS2 | Does the connection role have least privilege? | No, deploy access with limits | New deploy connections use Limited access: the role can create the resources your config asks for, but its policy denies IAM users and access keys, reserved instances and savings plans, billing changes, closing the account, account contacts and Organizations changes, turning off CloudTrail, and changing its own permissions. Every role Stacktape creates uses this policy as its permissions boundary. Roles that already existed in the account are outside these limits. Existing connections keep `AdministratorAccess` until you switch them; a read-only mode (`ReadOnlyAccess`) also exists. |
| AWS3 | Is the role's trust limited to one named Stacktape role? | No | The role trusts Stacktape's AWS account (`977946299200`) with a per-connection external ID, which is an identifier rather than a password. |
| AWS4 | Are AWS sessions short-lived and narrowed to the task? | Partly | Browser sessions last 15 minutes with a task-scoped session policy. Signed-in deploys get the connection role for one hour, renewed while they run. |
| AWS5 | Is Stacktape staff use of the role approved and logged separately? | No | Staff who run the service can technically use the role without second-person approval. Their changes show up in your CloudTrail, though not always with a name. |
| AWS6 | Can you see in CloudTrail who acted and revoke access anytime? | Partly | Current templates record Console users via `SourceIdentity` and CLI users in session names; background jobs name nobody. Revoke anytime by [disconnecting or deleting the stack](/for-ctos/aws-permissions#revoking-access). |
| AWS7 | Are deploy runners and non-role access limited? | Partly | The runner's own IAM role is narrow; deploys use a 12-hour token. Stacktape can also read and write the private cost-report bucket, which expires files after 30 days. |

## Authentication and access control

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| AUTH1 | Does the Console support SSO (SAML, OIDC), SCIM, and enforcement? | Yes | On Flexible and Enterprise. Owners are exempt from enforcement, SCIM groups don't set roles, and existing API keys keep working. |
| AUTH2 | Is multi-factor authentication available and enforceable? | Partly | Authenticator apps with backup codes and passkeys are on every plan. Required MFA counts Google or GitHub sign-in as a second step, and existing API keys keep working. |
| AUTH3 | Are passwords protected against guessing and known breaches? | Partly | Checked against Have I Been Pwned and hashed with scrypt. New passwords need at least 12 characters, and easy guesses are refused. |
| AUTH4 | Is access role-based? | Yes | Four fixed roles: Owner, Admin, Developer, and Viewer. Developers and Viewers can be scoped to chosen projects and AWS accounts. No custom roles. |
| AUTH5 | Are browser sessions time-limited and revocable? | Partly | Sessions last 30 days and extend with use, with no fresh sign-in for sensitive actions. Users can end any session from Account settings. |
| AUTH6 | Are API keys hashed, scoped, and time-limited? | Partly | New keys use a keyed hash, support optional scopes, and expire within 365 days. Replace older keys, which can be unhashed and without an expiry date. |

## Encryption

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| ENC1 | Do all public endpoints require modern TLS? | Yes | The Console, API, and website accept TLS 1.2 and 1.3 and refuse TLS 1.0 and 1.1. |
| ENC2 | Is Console data encrypted at rest, and can you use your own keys? | Partly | The database, file storage, object storage, and secret stores use AWS-managed keys. Customer-managed KMS keys aren't supported for Console data. |

## Secrets

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| SEC1 | Do application secrets stay in your AWS account? | Partly | `$Secret` values are stored only in your Secrets Manager. The Console can read workload configuration, which contains secrets you pass as environment variables. It doesn't store them. |
| SEC2 | Are secret values kept out of deployed workload configuration? | Partly | Values in Lambda or container `environment` variables resolve into the function or task definition. Container `secrets` keep a reference only. |
| SEC3 | Are connected integration credentials kept in a secret store? | Partly | Git, Slack app, and AI credentials live in Secrets Manager. Teams, Discord, custom webhook, and older Slack channel tokens live in our encrypted database; replace pre-v4 tokens. |
| SEC4 | Does Stacktape rotate application secrets automatically? | No | Stacktape does not configure automatic secret rotation. |

## Tenant isolation

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| TEN1 | Is each customer's data separated from other customers? | Partly | Customers of the Console share one database without row-level security. The application enforces organization access on requests for customer data. Enterprise: by agreement. |
| TEN2 | Is tenant isolation tested? | Partly | Two-tenant tests covering every API surface are on the release checklist, not enforced in CI on every commit. |
| TEN3 | Is access to each customer's AWS account isolated? | Partly | Each request uses only your organization's connection and external ID. Application checks enforce this rather than separate IAM identities per customer. |

## Logging and audit

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| LOG1 | Is there an audit log of user and admin actions? | Yes | On every plan, kept 400 days, with changes and selected refused attempts. Readable by Owners and Admins. |
| LOG2 | Are sign-ins and IP addresses in the audit log? | Partly | CLI sign-ins are recorded, browser sign-ins are not. Stacktape's events carry no IP address or user agent. |
| LOG3 | Can the audit log export to a SIEM? | Partly | Export as CSV or JSON, up to 50,000 rows at a time. CloudTrail events are exported separately from AWS. There is no public API or stream. |
| LOG4 | Can you see AWS API activity in your account? | Yes | The Console reads CloudTrail management events live for up to 90 days, in the regions you select, without copying them. |

## Backups, retention and deletion

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| BCK1 | Is the Console database backed up and protected from deletion? | Partly | Automated daily backups with 1-day retention, no copy in another region or account, and deletion protection is not turned on. |
| BCK2 | Is there a retention period for every kind of stored data? | Partly | Audit log 400 days, uptime and server logs 90, Git events 30, invoices 10 years. Deploy history, errors, incidents, cost reports, and findings stay until you ask. |
| BCK3 | Can users delete an account or organization data directly? | Partly | An Owner can delete an organization after removing its members and AWS accounts, which ends access and revokes keys. Email support@stacktape.com to erase accounts and history, within 30 days. |

## Development and releases

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| DEV1 | Must every change be reviewed and pass CI before merge? | No | Neither pull request reviews nor passing CI checks are required before merging. |
| DEV2 | Are main branches protected? | Partly | Force-push and deletion are blocked on the public repository's `main` branch. Protection doesn't cover every repository yet. |
| DEV3 | Does Stacktape run automated code scanning? | No | We don't run static security analysis yet. A secret scan runs on commits and in CI. |
| DEV4 | Do releases publish without long-lived tokens and a second approver? | Partly | npm, PyPI, and AWS publish via GitHub OIDC, but no second person is required to approve releases or Console deploys. |
| DEV5 | Can you verify what you install? | Partly | npm releases carry SLSA provenance and installers check a SHA-256 checksum. PyPI packages have no attestations, binaries aren't code-signed, and there is no CLI SBOM. |
| DEV6 | Is production separated from development in AWS? | No | Production and development run as separate stages in the same AWS account. |

## Vulnerability management

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| VUL1 | Is there a private way to report vulnerabilities? | Yes | Use [GitHub private advisories](https://github.com/stacktape/stacktape/security/advisories/new) or email support@stacktape.com. There is no `security.txt`. |
| VUL2 | Are there response times, legal safe harbor, or a bug bounty? | No | None are published. Our terms require written permission before testing. |
| VUL3 | Are Stacktape's own dependencies and images scanned? | Partly | Container images are scanned on push, without a regular review of the results. Automated dependency alerts aren't turned on yet. |
| VUL4 | Are customers' deployments scanned? | Yes | By default, connected accounts get up to 11 configuration checks per deploy and package checks against OSV.dev after the deploy and nightly. Findings don't block deploys. |

## Operations, availability and incident response

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| OPS1 | Is the Console highly available, with RPO and RTO targets? | No | It depends on a database in one availability zone, with no defined RPO or RTO. Your deployed apps run in your AWS account and keep running if the Console is down. |
| OPS2 | Is there an uptime SLA? | No | There is no service level agreement unless we signed one with you. |
| OPS3 | Is there a public status page? | Yes | Available at [status.stacktape.com](https://status.stacktape.com); it shows overall status without component history. |
| OPS4 | Is the Console monitored, and how are breaches reported? | Partly | Five public addresses are checked every minute, alerting our team after three failing minutes, with no on-call rota. Our terms commit to notice of a personal data breach without undue delay. |

## People and internal access

| ID | Question | Answer | Details |
| --- | --- | --- | --- |
| PPL1 | How is staff access to production controlled? | Partly | Limited to the few people at Stacktape who need it, via AWS single sign-on, without second-person approval yet. |

## Report a vulnerability

Report security issues privately through [GitHub private advisories](https://github.com/stacktape/stacktape/security/advisories/new) or by emailing [support@stacktape.com](mailto:support@stacktape.com). Ask for written permission before testing, because our [Terms of Use](https://stacktape.com/terms-of-use) require it.
