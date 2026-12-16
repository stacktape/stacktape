# Who can change production

Roles and guardrails stop mistakes by people who work through Stacktape. A hard limit has to be set in AWS, because anyone with AWS credentials of their own can go around any deployment tool.


## Where each control is enforced

| Control | Enforced by | Limits |
| --- | --- | --- |
| Review before merge | Your Git provider's branch protection | Covers only deploys from Git |
| Approval before production | Your CI provider | Git deployments from the Console have no approval step |
| Who can deploy where | The Console, before it gives out AWS credentials | Credentials cover the whole AWS account, not one project |
| Guardrails (18 rules) | The CLI, before it updates the stack, on laptops, in CI, and in Console deploys | Need a signed-in CLI or API key; direct AWS changes aren't checked |
| Deleting production | The Console and the CLI: Owners and Admins only | The CLI recognizes production by the stage name alone |
| Termination protection | CloudFormation | Blocks deleting the stack, not updating it; an administrator can turn it off |
| SCPs and separate AWS accounts | AWS Organizations | Only your management account can change them |

For `stacktape delete`, name your production stage `production`, `prod`, `prd`, or `live`, or use one of those as part of the name, such as `eu-prod`. The CLI then lets only Owners and Admins delete it. A production stage with another name, such as `main`, can be deleted from the CLI by a Developer, so turn on termination protection too.

## A setup for production

- Put production in a separate AWS account.
- Limit access to that AWS account to Owners, Admins, and CI in [Team and access control](/stacktape-console/team-and-access-control).
- Deploy production only from your own [CI/CD pipeline](/ci-cd-and-gitops/overview) after a protected branch and an approval step.
- Set `deploymentConfig.terminationProtection: true` in the config. If you turn it on only in AWS, the next deploy turns it off again.
- Turn on database deletion protection and [guardrails](/guardrails/overview).
- Attach AWS Organizations SCPs for actions nobody should run.
- Pin the CLI version in `package.json`.

## When someone leaves your team

Remove them under [Members](/stacktape-console/team-and-access-control), revoke any organization [API keys](/stacktape-console/api-keys) they had access to, and remove the AWS access you gave them yourself. With SCIM, your identity provider removes the member for you, but not those keys or AWS credentials.

## What you can see afterwards

The Console keeps deploy history and a 400-day [audit log](/stacktape-console/audit-log), and reads AWS CloudTrail live for the last 90 days, with the person behind most Console actions. Before deploying, run `stacktape diff` to [preview changes](/deployment-and-lifecycle/previewing-changes).

## Undoing a deploy

By default Stacktape keeps 25 previous versions, and you can [roll back](/deployment-and-lifecycle/rollbacks) to one without rebuilding. Rolling back restores code and configuration, not database migrations, so keep schema changes compatible with the previous release.
