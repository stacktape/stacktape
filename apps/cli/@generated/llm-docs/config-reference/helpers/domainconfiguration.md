# DomainConfiguration API Reference

## TypeScript definition

```typescript
type DomainConfiguration = {
  /** Your domain name (e.g., `mydomain.com` or `api.mydomain.com`). */
  domainName: string;
  /** Use your own TLS certificate instead of the auto-generated one. */
  customCertificateArn?: string;
  /** Skip DNS record creation for this domain. */
  disableDnsRecordCreation?: boolean;
};
```

## Property: `domainName`

- Required: yes
- Type: `string`

Your domain name (e.g., `mydomain.com` or `api.mydomain.com`).

Don't include the protocol (`https://`). The domain must have a Route53 hosted zone
in your AWS account, with your registrar's nameservers pointing to it.

Stacktape automatically creates a DNS record and provisions a free TLS certificate.

## Property: `customCertificateArn`

- Required: no
- Type: `string`

Use your own TLS certificate instead of the auto-generated one.

Provide the ARN of an ACM certificate from your AWS account.
Only needed if you have specific certificate requirements (e.g., EV/OV certs).
By default, Stacktape provisions and renews free certificates automatically.

## Property: `disableDnsRecordCreation`

- Required: no
- Type: `boolean`
- Default: `false`

Skip DNS record creation for this domain.

Set to `true` if you manage DNS records yourself (e.g., through Cloudflare or another DNS provider).
Stacktape will still provision the TLS certificate but won't touch your DNS.
