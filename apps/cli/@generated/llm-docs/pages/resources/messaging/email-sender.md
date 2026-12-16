# Email sender

An `email-sender` provisions or reuses a verified Amazon SES identity with scoped IAM sending permissions, DKIM records, bounce/complaint suppression, and feedback events. Give Stacktape a domain or exact email address, connect a workload with `connectTo`, and call SES with the AWS SDK.


Example (TypeScript):

```typescript
import { defineConfig, EmailSender, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const mail = new EmailSender({ identity: 'example.com' });

  const sendWelcomeEmail = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: 'src/send-welcome-email.ts'
    }),
    connectTo: [mail]
  });

  return {
    resources: {
      mail,
      sendWelcomeEmail
    }
  };
});
```


```ts
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

const ses = new SESv2Client({ region: process.env.STP_MAIL_REGION });

export const handler = async () => {
  await ses.send(new SendEmailCommand({
    FromEmailAddress: `hello@${process.env.STP_MAIL_IDENTITY}`,
    Destination: { ToAddresses: ['customer@example.net'] },
    ConfigurationSetName: process.env.STP_MAIL_CONFIGURATION_SET_NAME,
    Content: {
      Simple: {
        Subject: { Data: 'Welcome' },
        Body: { Text: { Data: 'Thanks for joining us.' } }
      }
    }
  }));
};
```

For managed identities (default), `connectTo` injects `STP_<NAME>_IDENTITY`, `STP_<NAME>_IDENTITY_ARN`, `STP_<NAME>_REGION`, `STP_<NAME>_CONFIGURATION_SET_NAME`, and `STP_<NAME>_FEEDBACK_TOPIC_ARN` (when `manageIdentity: false`, `FEEDBACK_TOPIC_ARN` is omitted and `CONFIGURATION_SET_NAME` is injected only if configured). IAM is scoped strictly to `ses:SendEmail` and `ses:SendRawEmail` on that identity and configuration set, never SES admin permissions.

## Managing in the Console

Open **Projects → `<project>` → `<stage>` → `<resource>`** in the Stacktape Console to inspect and operate a deployed `email-sender`:

- **Sender status**: see whether the identity is **Sending**, **Sandbox only**, **Not verified**, **Under review**, or **Sending stopped**, along with 24-hour sending quota usage and suppression settings.
- **DNS records to add**: while a domain is unverified, copy the three DKIM CNAME records directly from the Overview tab.
- **Send test email**: click **Send test email** in the header to verify end-to-end delivery from the identity (in the SES sandbox, the recipient must also be verified in SES).
- **Suppression check**: use **Is an address blocked?** to **Check** whether a recipient address is on the account-wide SES suppression list (from a bounce or spam complaint) and click **Unblock** to remove it.
- **Metrics**: open the **Metrics** tab to view SES sending activity.

## Shared identity lifecycle

Managed SES identities belong to the AWS account and region, not to a single Stacktape project or stage. Stacktape creates one deterministic, termination-protected shared CloudFormation stack per canonical identity (`example.com` is shared across every project and stage in that account and region; `billing@example.com` is a separate identity).


> Picture: In one AWS account and region, the production and staging stages of acme-shop and the production stage of acme-blog all send through one shared SES identity, example.com. Bounces and complaints from all three go to one feedback topic, which invokes the function processEmailFeedback in acme-shop production.


- **Retained on stack delete**: deleting a project stack does not delete the shared identity stack; the delete output lists retained shared resources. Stacktape does not garbage-collect shared email identities automatically.
- **Shared configuration set & feedback**: the shared stack owns one default configuration set (suppressing bounces and complaints automatically), one standard SNS feedback topic, and one event destination publishing `BOUNCE` and `COMPLAINT` events to it.
- **Identity-wide feedback**: subscribers receive events for every send using that identity and configuration set across all projects and stages. Make feedback handlers idempotent.

## Handle bounces and complaints

Attach the shared `feedbackTopicArn` to a Lambda function as an SNS event source:


Example (TypeScript):

```typescript
import {
  defineConfig,
  EmailSender,
  LambdaFunction,
  JsBundleLambdaPackaging,
  SnsIntegration
} from 'stacktape';

export default defineConfig(() => {
  const mail = new EmailSender({ identity: 'example.com' });

  const processEmailFeedback = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: 'src/process-email-feedback.ts'
    }),
    events: [new SnsIntegration({ snsTopicArn: mail.feedbackTopicArn })]
  });

  return {
    resources: {
      mail,
      processEmailFeedback
    }
  };
});
```


## Verification and DNS

- **Route 53 domain**: Stacktape uses 2048-bit Easy DKIM and creates the three DKIM CNAME records automatically when it finds a matching, delegated public Route 53 hosted zone (an undelegated zone in the account is not enough).
- **External DNS**: deployment succeeds while verification is pending and prints the exact CNAME records (also shown under **DNS records to add** in the Console). Add them at your DNS provider.
- **Exact email address**: SES sends a verification link to that mailbox; domain DKIM records are not created.
- **SES sandbox**: identities and sandbox status are regional. While in the sandbox, SES sends only to verified recipients at sandbox quotas. Stacktape warns and links to the AWS production-access request without blocking deploy.

## Use an identity managed elsewhere

Set `manageIdentity: false` to reference an SES identity already created outside Stacktape. Stacktape verifies that the exact identity exists in the target region and never modifies or broadens it. If an identity already exists outside Stacktape, deploying with the default `manageIdentity: true` stops and tells you to set `manageIdentity: false`.


Example (TypeScript):

```typescript
import { defineConfig, EmailSender } from 'stacktape';

export default defineConfig(() => {
  const mail = new EmailSender({
    identity: 'billing@example.com',
    manageIdentity: false,
    configurationSetName: 'centrally-managed-mail'
  });

  return {
    resources: {
      mail
    }
  };
});
```


`configurationSetName` is optional and valid only with `manageIdentity: false` (setting it on a managed identity fails validation). When set, Stacktape checks that it exists and scopes sending permissions to it. External identities do not get Stacktape's shared feedback topic.

## Current boundaries

`email-sender` does not configure custom MAIL FROM domains, DMARC records, BYODKIM keys, SES templates, bulk sending, inbound email, dedicated IPs, Virtual Deliverability Manager, or multi-region replication. Use raw CloudFormation resources and explicit IAM statements for those cases.


### Definition: `EmailSenderProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/email-senders` with definition name `EmailSenderProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `identity` | yes | `string` | - |
| `configurationSetName` | no | `string` | - |
| `manageIdentity` | no | `boolean` | `true` |
