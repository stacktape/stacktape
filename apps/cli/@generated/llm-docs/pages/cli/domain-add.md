# domain add

Adds an already-registered domain to your AWS account so Stacktape can manage Route 53 DNS and AWS ACM TLS certificates for it. Once ready, you can attach covered names to [web services](/resources/compute/web-service), [hosting buckets](/resources/frontend/static-hosting), [HTTP API Gateways](/resources/networking/http-api-gateway), and [WebSocket API Gateways](/resources/networking/websocket-api-gateway).

You can also add domains in the Console under **Configuration → Domains** (**Add domain**), where you can either move DNS to Route 53 or keep DNS at your current provider.

## Usage

```bash
stacktape domain add --region eu-west-1
```

Interactive wizard. Pass `--region` and enter the domain name when prompted; it prints `Domain ready to use in <region>.` once setup finishes.

## What it does

The wizard checks each step in order and stops at the first incomplete one:

1. **Enter domain name:** Enter a bare domain without a protocol, such as `mydomain.com` or a deeper subdomain like `api.internal.mydomain.com`. Stacktape checks registration and DNS ownership on the apex (root) domain.
2. **Check registration:** If the apex domain is not registered, the command prints a Route 53 registration link and exits.
3. **Verify DNS ownership:** If DNS is managed outside AWS, the command asks whether to move DNS management to Route 53. If confirmed and no hosted zone exists, it asks to create one and prints the name servers to configure at your registrar.
4. **Provision TLS certificates:** Stacktape checks for matching ACM certificates in the selected region and in `us-east-1` for CloudFront. It asks before requesting any missing certificates and adds a DNS validation record for each pending certificate.

Stacktape saves domain status in SSM Parameter Store after hosted-zone creation and certificate-validation setup, and prints `https://console.stacktape.com/domains` to check progress. Re-run `domain add` after DNS propagation or certificate validation completes.

## DNS ownership scenarios

### DNS already verified

If DNS ownership is already verified in Route 53, the command skips hosted-zone setup and proceeds to TLS certificate provisioning.

### DNS managed outside AWS

When DNS is managed outside AWS, the command asks whether to manage DNS records in Route 53. If you confirm:

1. Stacktape asks to create a Route 53 hosted zone if one does not already exist.
2. It prints the name server records to configure at your registrar.
3. Wait for DNS propagation (hours to days depending on the registrar and previous TTLs).
4. Re-run `domain add` to provision and validate the TLS certificates.

If the domain already serves live traffic, copy its existing DNS records into the new Route 53 hosted zone before updating name servers at your registrar to reduce the risk of downtime.

## TLS certificates

Stacktape requests ACM certificates with DNS validation. For a two-label root domain like `mydomain.com`, a new certificate covers both `mydomain.com` and `*.mydomain.com` (one subdomain level). For names with more than two labels, Stacktape requests only the exact name you enter.

If you select `us-east-1`, one certificate serves both regional resources and CloudFront. Otherwise Stacktape checks both regions and reuses matching certificates. DNS validation can take a few minutes.

## Arguments reference


## CLI Options: `stacktape domain add`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


## Examples

Add a domain in `eu-west-1`:

```bash
stacktape domain add --region eu-west-1
```

Add a domain in a specific connected AWS account:

```bash
stacktape domain add --region eu-west-1 --aws-account my-prod-account
```

## Related commands

- [`deploy`](/cli/deploy): deploy a stack using the added domain via [custom domains](/resources/networking/custom-domains).
- [`defaults set`](/cli/defaults-configure): set a default region so you can omit `--region`.

## FAQ

### Can I add a subdomain instead of a root domain?

Yes. Enter the bare subdomain without a protocol. `api.mydomain.com` is covered by `*.mydomain.com`, while deeper names like `api.internal.mydomain.com` get their own certificate; Stacktape checks DNS ownership on `mydomain.com` either way.

### Do I need to run this command in every region?

Run `domain add` in each AWS region where regional resources (such as load balancers or API Gateways) use the domain. Stacktape also checks and provisions the `us-east-1` certificate required by CloudFront.

### Is there a cost for adding a domain?

ACM certificates are free. You pay your registrar for the domain and AWS for the Route 53 hosted zone; [Route 53 query charges](https://aws.amazon.com/route53/pricing/) depend on the record (alias queries to CloudFront and Elastic Load Balancers are free).
