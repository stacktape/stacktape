# Single-tenant Console

On Enterprise, we offer to set up the whole Console in your AWS account, for your organization alone. It is done by agreement and starts with engineering work on both sides. No customer runs one yet, so this page describes the planned design and what we agree on first.


## What it changes

The Console, its database, and its secrets will live in your own AWS account and region. The IAM role that deploys your stacks will trust your AWS account instead of ours, and the shared Console and its database are not involved. Because you hold the access and choose what runs, this can make your [SOC 2 vendor review](/for-ctos/soc-2-and-compliance) simpler.

## How we run it with you

| Topic | Our starting point |
| --- | --- |
| Access | Our team has no standing access. For hands-on help, you grant an expiring role logged in your CloudTrail. |
| Updates | We publish versions with release notes and migration steps. You decide when to install them; we can't push code into your account. |
| Data | Nothing is sent to us by default: no usage statistics, no error reports, and no license check that stops the Console. The acceptance test confirms it. |
| Outside services | Off until you turn them on: AI providers, Slack, Git hosting, and vulnerability lookups at OSV.dev. |
| Support | You send a description or a redacted example first. Hours and response times are set in your contract. |
| Backups and recovery | The database is in your account, so you set retention and test restores using procedures we supply. |
| Security fixes | We notify your named contact within the notice period set in your contract. |

## What to agree on before you sign

- The AWS region where the Console runs.
- Who installs updates and how quickly security fixes go in.
- Who can access the installation.
- Which integrations can send data out of your account.
- Your own domain names, because shared `stacktape-app.com` addresses aren't part of a single-tenant setup.
- How you verify all of these limits in an acceptance test.
- What happens at the end of the contract.

## What it doesn't settle

Running the Console yourself means you own its backups, updates, and monitoring. Whether we count as a software supplier or a service provider is still for you and your auditor to settle. Some features may still use AWS services outside your region, such as uptime checks running from several regions.

## How to start

Schedule a meeting from **Subscription plans** in the Console, or email [support@stacktape.com](mailto:support@stacktape.com).
