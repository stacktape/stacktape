# Stacktape for CTOs

Your apps run in your AWS account as plain CloudFormation stacks. Stacktape deploys and watches them, and they keep running if Stacktape goes down or you stop using it.

## The short answers

| Question | Answer | More |
| --- | --- | --- |
| Where do our apps and data run? | In your AWS account. Databases, files, full logs, secrets, and builds stay there. | [What leaves your AWS account](/for-ctos/what-leaves-your-aws-account) |
| What does Stacktape store? | Deploy history, AWS cost reports, uptime results, security findings, incidents, and masked errors. It doesn't store your application data, full logs, or secrets. | [What leaves your AWS account](/for-ctos/what-leaves-your-aws-account) |
| What can it do in our AWS account? | New connections get Limited access: the role can deploy your resources, but denies IAM users and access keys, reserved instances and savings plans, billing changes, closing the account, Organizations changes, turning off CloudTrail, and changing its own permissions. Existing connections keep `AdministratorAccess` until you switch them. You can add SCPs and delete the role anytime. | [AWS permissions](/for-ctos/aws-permissions) |
| Are you SOC 2 certified? | No. No ISO 27001 either. SOC 2 doesn't require every vendor to have a report, but expect to include us in your vendor review. | [SOC 2 and compliance](/for-ctos/soc-2-and-compliance) |
| Can we run the Console ourselves? | By agreement on Enterprise. No customer runs one yet. | [Single-tenant Console](/for-ctos/single-tenant-console) |
| What if Stacktape is down? | Apps keep running. Deploys through the Console or with an API key fail until it returns. With some preparation, you can deploy with your own AWS credentials. | [If Stacktape is down](/for-ctos/if-stacktape-is-down) |
| How do we leave? | Keep your CloudFormation stacks; keep deploying with the MIT CLI without an account, or stop using Stacktape too. | [Leaving Stacktape](/for-ctos/leaving-stacktape) |
| Who can change production? | Roles and guardrails stop mistakes through Stacktape. Hard limits live in AWS (separate accounts, SCPs, termination protection) and your CI approvals. | [Who can change production](/for-ctos/who-can-change-production) |
| What does it cost as we grow? | 19–29% of managed AWS spend (before AWS credits), no per-person fee. $4,000/month adds $1,040; $20,000 adds $4,200. The account-free CLI has no fee. | [Billing and subscription](/stacktape-console/billing-and-subscription) |

## Three ways to run it


| | CLI without an account | Console (Free, Flexible) | Single-tenant Console (Enterprise) |
| --- | --- | --- | --- |
| Where the Console runs | None | Our AWS account in Ireland (`eu-west-1`) | Your AWS account |
| AWS access we hold | None | An IAM role you create and can delete | None by default, by agreement |
| Operational data we hold | CLI usage statistics you can turn off | Deploys, costs, errors, incidents | None by default, by agreement |
| Who updates it | You | We do | You choose when, by agreement |
| Availability | Now | Now | By agreement |

## When Stacktape is the wrong choice

- You deploy to other clouds or your own servers; Stacktape only deploys to AWS.
- Your policy accepts only vendors with a SOC 2 or ISO 27001 report.
- Your policy forbids a vendor role with broad deploy access (even with Limited access's deny list), and you don't want to use the CLI alone.
- You have a platform team that wants to own Terraform or Kubernetes.
- You need a contractual uptime guarantee for the deployment tool on a standard plan.

For a vendor review, the [Security questionnaire](/for-ctos/security-questionnaire) has an answer to most questions.
