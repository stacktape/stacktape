# UserVerificationMessageConfig API Reference

Resource type: `user-auth-pool`

## TypeScript definition

```typescript
type UserVerificationMessageConfig = {
  /** Email body when verifying with a code

Used when `userVerificationType` is `email-code`. The message typically contains a `{####}` placeholder
that Cognito replaces with a one‑time verification code. */
  emailMessageUsingCode?: string;
  /** Email body when verifying with a link

Used when `userVerificationType` is `email-link`. Cognito replaces special markers like `{##verify your email##}`
with a clickable URL. */
  emailMessageUsingLink?: string;
  /** Email subject when verifying with a code */
  emailSubjectUsingCode?: string;
  /** Email subject when verifying with a link */
  emailSubjectUsingLink?: string;
  /** SMS verification message */
  smsMessage?: string;
};
```

## Property: `emailMessageUsingCode`

- Required: no
- Type: `string`

Email body when verifying with a code

Used when `userVerificationType` is `email-code`. The message typically contains a `{####}` placeholder
that Cognito replaces with a one‑time verification code.

## Property: `emailMessageUsingLink`

- Required: no
- Type: `string`

Email body when verifying with a link

Used when `userVerificationType` is `email-link`. Cognito replaces special markers like `{##verify your email##}`
with a clickable URL.

## Property: `emailSubjectUsingCode`

- Required: no
- Type: `string`

Email subject when verifying with a code

## Property: `emailSubjectUsingLink`

- Required: no
- Type: `string`

Email subject when verifying with a link

## Property: `smsMessage`

- Required: no
- Type: `string`

SMS verification message

Text of the SMS Cognito sends when verifying a phone number (for example containing `{}`).
