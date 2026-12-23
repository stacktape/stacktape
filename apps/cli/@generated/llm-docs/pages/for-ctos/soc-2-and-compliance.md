# SOC 2 and compliance

Stacktape has no SOC 2 report, no ISO 27001 certificate, and no third-party penetration test. That doesn't rule out your own SOC 2 audit: the standard asks you to assess and monitor your vendors, not to use only vendors with a report.

The requirement is CC9.2 in the AICPA criteria. Your vendor policy and your auditor decide what evidence is enough, so agree on it with your auditor before you rely on us.

## What your auditor will ask about us


| How you run Stacktape | What is in scope |
| --- | --- |
| CLI without an account | An open-source tool your team runs, like Terraform. Scope covers how you choose, update, and review it. |
| The Console | A vendor with privileged AWS access and operational data. Put us in your vendor review and decide with your auditor which controls you rely on. |
| Single-tenant Console (by agreement) | Meant to make us a software supplier: you run it, hold access, and choose updates, while we hold no standing access. |

## What to put in your vendor review

Include these documents in your assessment:

- [AWS permissions](/for-ctos/aws-permissions)
- [What stays in your AWS account and what leaves it](/for-ctos/what-leaves-your-aws-account), including sub-processors
- [Security questionnaire](/for-ctos/security-questionnaire)
- [Terms of Use](https://stacktape.com/terms-of-use), [Privacy Policy](https://stacktape.com/privacy-policy), and a signed DPA on request

Document the limits you set yourself alongside them: a separate production AWS account, SCPs, your own CloudTrail trail, and deployment approvals in CI.

If your policy requires a SOC 2 or ISO 27001 report from every vendor with access to production, the Console does not meet that today. Running the [CLI without an account](/without-an-account/overview) with your own AWS credentials avoids giving Stacktape access to your AWS account.

## Evidence you can collect from Stacktape

| What auditors look at | What you can show | Still yours to do |
| --- | --- | --- |
| Access (CC6) | SSO and SCIM (Flexible, Enterprise), four roles, project and AWS account limits, required two-step verification | Review members and API keys regularly; SCIM groups don't set roles |
| Change management (CC8) | Deploy history linked to commits, guardrails, preview of changes | Enforce approvals in your Git provider or CI |
| Monitoring (CC7) | Alarms, incidents, error tracking, and uptime checks | Decide who responds and keep a record |
| Vulnerabilities (CC7) | Configuration checks on each deploy and nightly package checks, both on by default | Fix and track issues; findings don't block a deploy |
| Audit trail | 400 days of events on every plan, CSV or JSON export, live CloudTrail for 90 days | Set up your own CloudTrail trail for longer; browser sign-ins aren't in the audit log |
| Recovery (A1) | Config settings for backups, point-in-time recovery, and deletion protection | Turn them on and test a restore |

## GDPR

Stacktape s.r.o. is a Slovak company. Our [Terms of Use](https://stacktape.com/terms-of-use) include data processing terms for the personal data we process for you: breach notice without undue delay, and your right to audit at reasonable notice and at your cost. Transfers outside the EEA rely on an adequacy decision or standard contractual clauses. For a signed DPA, email [support@stacktape.com](mailto:support@stacktape.com).

## HIPAA

We don't offer a BAA today. Your databases and files stay in your own AWS account, where you need a BAA with AWS and services that are eligible under it. The role you create for the Console has broad deploy access to that account (Limited access on new connections, or administrator access on existing ones until you switch them), so ask your compliance advisor whether you also need a BAA with us. If you do, use the [CLI without an account](/without-an-account/overview) for that workload, which gives Stacktape no access to your AWS account. With the Console, keep health data out of logs and error messages.
