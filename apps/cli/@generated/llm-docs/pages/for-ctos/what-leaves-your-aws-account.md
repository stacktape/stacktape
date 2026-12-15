# What stays in your AWS account and what leaves it

Your application data, full logs, secrets, builds, and traces are stored in your AWS account. The Console stores operational records: deploys, cost reports, uptime results, security findings, incidents, and masked errors.


## Stays in your AWS account

| Data | Where it lives |
| --- | --- |
| Application data, databases, and files | Your AWS account. The Console never copies them. |
| Full logs | CloudWatch in your account. The Console shows them in your browser and does not store them. |
| Secrets (`$Secret`) | AWS Secrets Manager in your account. The Console reads and writes them from your browser. |
| Builds, container images, and deploy artifacts | Builds run on runners in your account. Images stay in your ECR and bundles in your S3. |
| Traces | X-Ray Transaction Search (`aws/spans` in CloudWatch) in your account. The Console reads them live. |
| Synthetic test screenshots and artifacts | Your deployment S3 bucket and CloudWatch Logs. The Console reads them from your browser with short-lived credentials. |

The Console can read more than it stores. To investigate an incident or find savings, it reads log excerpts and the configuration of your functions and containers. That configuration includes environment variables, so a secret passed as one is readable there. In containers, use [`secrets`](/configuration/secrets) to pass only a reference.

## Stored by the Console

| What | Detail | Kept for |
| --- | --- | --- |
| Deploy history | Who ran which command, its options, stack, stage, region, AWS account ID and access key ID (never the secret key), commit, and error text | Until you ask us to delete it, or delete a stage that never deployed |
| AWS Cost and Usage Reports | Copies of the reports, the cost figures made from them, and the resource sizes behind savings suggestions | Until you ask |
| Errors | Message, stack trace, and one masked log line (newest 100 samples per error) | Until you ask |
| Incidents and alarm events | Incident records and alarm states; for AI features also the masked evidence, the answers, and proposed fixes | Until you ask |
| Uptime checks | The URL, settings, and who gets notified; results and response times | Results: 90 days |
| Security findings | Configuration and vulnerability findings; package list is read into memory and not stored | Until you ask |
| Git events | Commit messages, author names, and emails | 30 days |
| Audit log | Organization, access, and settings changes | 400 days |
| People | Name, email, sign-in details, sessions with IP address and browser | Until the account is deleted |
| Connected services | Credentials for Git, Slack, AI providers, and alert channels, encrypted at rest | Until you disconnect them |
| Billing | Billing contact and invoices; card data stays with Paddle | 10 years |

## Masking

Known secret formats, email usernames, IP addresses, and card numbers are masked in your account before an error leaves it, and again on arrival. Names, phone numbers, and secrets in an unknown format can still get through, so keep them out of error messages and logs.

## Where it is stored

The Console and its database run in AWS in Ireland (`eu-west-1`). Stored data is encrypted, and public connections use TLS 1.2 or later. All customers share one database, and the application checks that a request for an organization's data comes from a member of it. For an isolated Console, see [Single-tenant Console](/for-ctos/single-tenant-console) (by agreement).

## Who else receives data

| Company | What for | Where |
| --- | --- | --- |
| Amazon Web Services | Hosting and email | Ireland |
| PostHog | Product analytics and error tracking | EU (Germany) |
| Slack | Notifications to our team, such as a failed deploy with your organization, project, the user's email, and a masked error excerpt | US |
| Paddle | Billing | UK |
| Google and GitHub | Sign-in | US |
| Algolia | Docs search | US/EU |
| Cal.com | Booking a call | US |

Git providers, chat tools, email recipients, and webhooks that you connect receive what you send there, such as alerts and pull request comments.

OSV.dev receives package names and versions for vulnerability checks, and Have I Been Pwned receives the first five characters of a password hash. Neither gets a name or email. We email your Owners 30 days before adding a new sub-processor. See our [Privacy Policy](https://stacktape.com/privacy-policy).

## AI providers

AI features run only with a key or sign-in you connect. Briefings send masked evidence. Investigate and Fix runs can send your source code and command output unmasked. See [Incident AI](/observability/incident-ai#what-leaves-your-aws-account). We don't train AI models on your content.

## The CLI

The CLI sends usage statistics to PostHog in the EU and, when you are signed in, masked error and crash reports. It never sends your config, source code, environment values, or credentials. Turn it off with `STP_DISABLE_TELEMETRY=1`. See [CLI telemetry](/without-an-account/overview#telemetry).

## Deletion

Email [support@stacktape.com](mailto:support@stacktape.com) to delete an account or stored data. We delete it within 30 days, except what the law requires us to keep (invoices for 10 years). See [Account settings](/stacktape-console/account-settings).
