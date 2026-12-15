# Custom Domains

Serve your Stacktape resources at your own hostnames (such as `api.example.com` or `app.example.com`). Move DNS to Route 53 so Stacktape creates DNS records and manages certificates automatically, or [keep DNS at your current provider](#external-dns).


## When to use

- **Production and customer-facing stages**: branded URLs (`api.yourcompany.com`) instead of generated hostnames.
- **Per-stage subdomains**: separate stages under one root domain (`api.example.com`, `api-staging.example.com`).
- **Shared root domain**: serve `app.example.com` and `api.example.com` from one Route 53 hosted zone.

## When NOT to use

- **Throwaway or early dev stages**: default `*.stacktape-app.com` URLs work immediately with no DNS setup.
- **Internal-only services**: [private services](/resources/compute/private-service) use ECS Service Connect by default, or an internal load balancer.

## Supported resources

| Resource | Config property | Typical use case |
|----------|-----------------|-----------------|
| [HTTP API Gateway](/resources/networking/http-api-gateway) | `customDomains` | `api.example.com` for Lambda APIs |
| [WebSocket API Gateway](/resources/networking/websocket-api-gateway) | `customDomains` | `realtime.example.com` for real-time APIs |
| [Application Load Balancer](/resources/networking/application-load-balancer) | `customDomains` | `app.example.com` for container workloads |
| [Network Load Balancer](/resources/networking/network-load-balancer) | `customDomains` | TCP/TLS services at a custom domain |
| [CDN](/resources/networking/cdn) | `cdn.customDomains` | `cdn.example.com`, buckets, and Lambda URLs |
| [AppSync API](/resources/networking/appsync-api) | `customDomain` | Branded GraphQL endpoint (`us-east-1` cert) |
| [User Auth Pool](/resources/security/user-auth-pool) | `customDomain` | Branded Cognito hosted UI (`us-east-1` cert) |

Each entry uses `DomainConfiguration`: `domainName` (required), `customCertificateArn` (optional), and `disableDnsRecordCreation` (optional, default `false`). For [web services](/resources/compute/web-service), [hosting buckets](/resources/frontend/static-hosting), and SSR frontends, attach custom domains on their underlying load balancer or CDN config.

An API Gateway custom domain can't mix HTTP and WebSocket mappings. Use separate hostnames (such as `api.example.com` and `realtime.example.com`); Stacktape rejects duplicate attachment before deploy.

## Addresses under stacktape-app.com

A resource without its own domain gets an address under `stacktape-app.com`, such as `web-myshop-production.stacktape-app.com`. When another stack already has that name, Stacktape adds a hyphen and four random characters. Stacks that had these addresses before keep their longer ones, which end with a hash.

To choose the address yourself, put a `stacktape-app.com` name in `customDomains`. You don't need a domain, a hosted zone or a certificate:


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(({ stage }) => {
  const myApi = new HttpApiGateway({
    customDomains: [{ domainName: `myshop-${stage}.stacktape-app.com` }]
  });

  return {
    resources: { myApi }
  };
});
```


- A name belongs to one stack, first come, first served. The deploy stops if someone else has it, and names your own stack when that stack is in your organization. A config deployed to several stages needs a name per stage, as in the example.
- A name is 3 to 40 lowercase letters, digits and hyphens, with nothing before it such as `api.`. Names of well-known brands and of infrastructure, such as `www` or `login`, are refused.
- Use one per resource and one per CDN. It can't share a `customDomains` list with your own domains, and it doesn't take `customCertificateArn` or `disableDnsRecordCreation`.
- It works on web services, load balancers, HTTP APIs, CDNs, hosting buckets and the web framework resources. WebSocket APIs, AppSync APIs, user pools and Convex need your own domain.
- When you remove the name or delete the stack, your organization can take it back for 30 days. After that, anyone can.

## Prerequisites

For Stacktape-managed DNS, point your domain's nameservers at a Route 53 hosted zone in your AWS account. One hosted zone for `example.com` covers all subdomains (`api.example.com`, `app.example.com`).

### In the Console

1. Open **Configuration → Domains** in the Console and click **Add domain**.
2. Choose **Move DNS to Route 53**, enter your root domain (`example.com`), and click **Add domain**. Stacktape creates the Route 53 hosted zone.
3. Open the domain row and follow its setup steps:
   - **Review DNS records**: if the domain is already live, import or copy your existing website and email records before switching nameservers.
   - **Change the nameservers**: update your registrar to the four Route 53 nameservers shown, then click **Check now**.
   - **HTTPS certificates**: click **Request certificates**. Stacktape requests free ACM certificates covering `example.com` and `*.example.com` in your AWS account's preferred region and in `us-east-1` (required for CloudFront), and adds their DNS validation records automatically.
4. Wait until the domain status shows **Ready** (certificates issued in ACM). Once ready, deploy and Stacktape discovers the Route 53 zone and certificates automatically.


### Using the CLI

Run [`stacktape domain add --region <region>`](/cli/domain-add) if you prefer the terminal, or whenever you:

- deploy to a region other than your connected AWS account's preferred region, or
- need a multi-level subdomain (such as `api.dev.example.com`) that a single-level `*.example.com` wildcard doesn't cover.

Enter the hostname when prompted, update nameservers if creating a new zone, and run the command again once nameservers point to Route 53. Wait until ACM shows **Issued** before deploying.

## Basic example


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    customDomains: [{ domainName: 'api.example.com' }]
  });

  return {
    resources: { myApi }
  };
});
```


Pass the bare hostname (`api.example.com`) without `https://`. Stacktape attaches the matching issued certificate and creates the Route 53 alias record on deploy.

## TLS certificates

With Route 53 DNS, Stacktape requests free AWS Certificate Manager (ACM) certificates automatically. Set `customCertificateArn` when using external DNS or an existing ACM certificate:


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    customDomains: [
      {
        domainName: 'api.example.com',
        customCertificateArn: 'arn:aws:acm:eu-west-1:123456789012:certificate/abc-def-123'
      }
    ]
  });

  return {
    resources: { myApi }
  };
});
```


The certificate must be in ACM in your AWS account and match `domainName`:

- **`us-east-1`**: required for CloudFront CDNs, AppSync custom domains, and Cognito user pools.
- **Stack's deploy region**: required for regional API Gateways and Load Balancers.

## External DNS

Keep DNS at your current provider (such as Cloudflare) by setting both `customCertificateArn` and `disableDnsRecordCreation: true`. Stacktape then skips its Route 53 hosted-zone lookup for that hostname.

1. Request a public certificate in ACM in the [region your resource requires](#tls-certificates) covering every hostname you'll serve (a certificate for `example.com` alone doesn't cover `app.example.com`).
2. Add ACM's validation CNAME records at your DNS provider and wait for status **Issued**.
3. Add `customCertificateArn` and `disableDnsRecordCreation: true` in your config and deploy.
4. At your DNS provider, create a CNAME pointing `app.example.com` at the AWS target hostname (for apex `example.com`, use alias or CNAME flattening if supported):
   - **Load balancer**: **DNS name** in EC2 → Load Balancers.
   - **Regional API Gateway**: **Regional domain name** in API Gateway → Custom domain names.
   - **CDN**: CloudFront distribution domain name.
   - **AppSync / Cognito**: domain target shown in AppSync, or the alias target in Cognito (Cognito also requires an A record on the parent domain before deploy; see [AWS Cognito docs](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-add-custom-domain.html)).


Example (TypeScript):

```typescript
import { defineConfig, ApplicationLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const myAlb = new ApplicationLoadBalancer({
    customDomains: [
      {
        domainName: 'app.example.com',
        customCertificateArn: 'arn:aws:acm:eu-west-1:123456789012:certificate/abc-def-123',
        disableDnsRecordCreation: true
      }
    ]
  });

  return {
    resources: { myAlb }
  };
});
```


## Multiple domains

Attach multiple hostnames to one resource in `customDomains`. You can mix Route 53 and external DNS entries on the same resource:


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const myApi = new HttpApiGateway({
    customDomains: [
      { domainName: 'api.example.com' },
      { domainName: 'api.mycompany.io' },
      {
        domainName: 'api-legacy.example.com',
        customCertificateArn: 'arn:aws:acm:eu-west-1:123456789012:certificate/abc-def-456',
        disableDnsRecordCreation: true
      }
    ]
  });

  return {
    resources: { myApi }
  };
});
```


Each distinct root domain managed by Stacktape needs its own Route 53 hosted zone.

## API Reference


### Definition: `DomainConfiguration`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/helpers` with definition name `DomainConfiguration`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `domainName` | yes | `string` | - |
| `customCertificateArn` | no | `string` | - |
| `disableDnsRecordCreation` | no | `boolean` | `false` |


## FAQ

### Can I use a domain registered outside AWS?

Yes. Keep the registration at your registrar and either point its nameservers to Route 53 (in **Configuration → Domains**) or follow the [external DNS steps](#external-dns).

### Can I use Cloudflare with Stacktape custom domains?

Yes. Keep DNS at Cloudflare using the [external DNS setup](#external-dns). Domains bought through [Cloudflare Registrar](https://developers.cloudflare.com/registrar/faq/#can-i-use-my-own-third-party-nameservers) don't allow custom nameservers, so keep DNS there or transfer the registration before moving to Route 53.

### Do TLS certificates renew automatically?

Yes. ACM renews DNS-validated certificates automatically while they are in use, as long as the validation CNAME records stay in place ([ACM renewal rules](https://docs.aws.amazon.com/acm/latest/userguide/dns-renewal-validation.html)). Imported certificates must be renewed manually.

### How much do custom domains cost on AWS?

ACM certificates are free. Route 53 charges ~$0.50/month per hosted zone plus per-query fees ([Route 53 pricing](https://aws.amazon.com/route53/pricing/)), and one hosted zone covers all subdomains under that root domain.
