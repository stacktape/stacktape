# InviteMessageConfig API Reference

Resource type: `user-auth-pool`

## TypeScript definition

```typescript
type InviteMessageConfig = {
  /** Invitation email body */
  emailMessage?: string;
  /** Invitation email subject */
  emailSubject?: string;
  /** Invitation SMS body */
  smsMessage?: string;
};
```

## Property: `emailMessage`

- Required: no
- Type: `string`

Invitation email body

The text of the email sent when an administrator creates a new user.
You can reference placeholders like `{username}` and `{}` (temporary password or code) in the message.

## Property: `emailSubject`

- Required: no
- Type: `string`

Invitation email subject

## Property: `smsMessage`

- Required: no
- Type: `string`

Invitation SMS body

The content of the SMS message sent when new users are created with a phone number.
As with email, you can include placeholders such as `{username}` and `{}`.
