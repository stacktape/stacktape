# Who is responsible for what

AWS runs the underlying cloud services, Stacktape generates CloudFormation and operates the Console, and your team owns your code, configuration, access, and AWS account. Some defaults favor a fast start, so check them before production.

## Division of responsibility

| Area | AWS | Stacktape | You |
| --- | --- | --- | --- |
| Physical hosts and managed services | Runs hardware and managed services | — | Choose services and regions |
| The Console and its data | Hosts underlying infrastructure | Runs the Console and its database | Manage members, roles, and API keys |
| Generated CloudFormation | Executes templates | Generates templates from your config | Review diffs and pin CLI versions |
| Runtime and OS patches | Patches Lambda, Fargate, and RDS | — | Patch your container base images and packages |
| Application code and dependencies | — | Scans deployed packages nightly (Console) | Write code and patch vulnerable packages |
| Who has access | Enforces IAM and SCPs | Enforces Console roles and guardrails | Assign roles, review keys, and set SCPs |
| Secrets | Stores encrypted values in Secrets Manager | Wires references; Console edits from browser | Supply values and rotate credentials |
| Backups | Runs snapshots and backup plans | Configures what your config specifies | Choose retention and test restores |
| Incident response | Handles AWS service incidents | Handles Console incidents | Handle your application incidents |
| AWS bill | Bills your AWS account directly | Shows cost reports and estimates | Pay AWS and set budgets |

## Defaults to change before production

These apply when your config doesn't set the value. `stacktape init` already writes safer ones where it can: private database access, seven days of backups, and deletion protection for production.

| Default | Change it with |
| --- | --- |
| SQL databases accept connections from the internet, with a password | `accessibility.accessibilityMode: 'vpc'`; add `forceDisablePublicIp: true` to remove the public IP |
| SQL database backups are kept for one day | `automatedBackupRetentionDays` (up to `35`) |
| Deleting a stage deletes its SQL database | `deletionProtection: 'production'` |
| Containers run in public subnets and accept traffic only from their load balancer, gateway, or connected services | `usePrivateSubnetsWithNAT: true`, with `stackConfig.nat` |
| Buckets are private unless you make them public, but S3 Block Public Access is off | Keep S3 Block Public Access on for the whole AWS account if you have no public buckets |
| Point-in-time recovery for DynamoDB and backups for EFS and Redis are off | `enablePointInTimeRecovery: true` (DynamoDB), `backupEnabled: true` (EFS), `automatedBackupRetentionDays` (Redis) |
| Stacktape doesn't turn on GuardDuty, Security Hub, or a CloudTrail trail | Turn them on for your AWS account |

You can require private databases, deletion protection, and recoverable data stores on production stages with [security and data protection guardrails](/guardrails/security-and-data-protection). For the full production checklist, see [Going to production](/getting-started/going-to-production).
