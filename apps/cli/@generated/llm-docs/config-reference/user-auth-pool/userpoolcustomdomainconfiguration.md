# UserPoolCustomDomainConfiguration API Reference

Resource type: `user-auth-pool`

## TypeScript definition

```typescript
type UserPoolCustomDomainConfiguration = {
  /** Domain Name */
  domainName: string;
  /** Custom Certificate ARN */
  customCertificateArn?: string;
  /** Disable DNS Record Creation */
  disableDnsRecordCreation?: boolean;
};
```

## Property: `domainName`

- Required: yes
- Type: `string`

Domain Name

Fully qualified domain name for the Cognito Hosted UI (e.g., `auth.example.com`).

## Property: `customCertificateArn`

- Required: no
- Type: `string`

Custom Certificate ARN

ARN of an ACM certificate in **us-east-1** to use for this domain.
By default, Stacktape uses the certificate associated with your domain in us-east-1.

The certificate must be in us-east-1 because Cognito uses CloudFront for custom domains.

## Property: `disableDnsRecordCreation`

- Required: no
- Type: `boolean`
- Default: `false`

Disable DNS Record Creation

If `true`, Stacktape will not create a DNS record for this domain.
