# Network Load Balancer

A Stacktape Network Load Balancer creates an AWS NLB that forwards TCP and TLS connections to container workloads at Layer 4 with no HTTP parsing overhead. Use it for MQTT, gRPC with TLS pass-through, database proxies, or game servers.

A TLS listener without `customDomains` or its own `customCertificateArns` needs a Console-provided `*.stacktape-app.com` domain. Deploying without the Console stops with `CONFIG_NEEDS_CONSOLE`.

## When to use

Use a Network Load Balancer when your workload speaks a non-HTTP protocol or needs raw TCP or TLS pass-through:

- **MQTT brokers**: IoT devices connecting over TCP (port 1883) or TLS (port 8883).
- **Game servers**: multiplayer backends using custom binary protocols over TCP.
- **gRPC services**: use a TCP listener to pass the TLS connection through to your container.
- **Database proxies**: expose PgBouncer, ProxySQL, or similar proxies behind a stable endpoint.
- **Custom TCP protocols**: message brokers, streaming protocols, or proprietary wire protocols.

## When NOT to use

- **HTTP/HTTPS APIs or web apps**: use an [Application Load Balancer](/resources/networking/application-load-balancer) for routing by path, host, headers, query params, and source IPs, or an [HTTP API Gateway](/resources/networking/http-api-gateway) for Lambda-backed HTTP APIs.
- **Lambda-backed APIs**: NLB targets container workloads only.
- **CDN, WAF, or gradual deployments**: NLB does not support [CDN](/resources/networking/cdn), [web application firewall](/resources/security/web-application-firewall), or gradual deployments. Use an [Application Load Balancer](/resources/networking/application-load-balancer) instead.


## Feature Comparison

| Feature | Network Load Balancer | Application Load Balancer |
| --- | --- | --- |
| OSI layer | Layer 4 (TCP/TLS) | Layer 7 (HTTP/HTTPS) |
| Best for | Non-HTTP protocols | HTTP APIs and web apps |
| Routing | Port-based only | Path, host, headers, query params, source IPs |
| TLS termination | Optional (TLS listeners) | Always (HTTPS) |
| CDN support | no | yes |
| Firewall (WAF) | no | yes |
| Latency | Lower (no HTTP parsing) | Low (HTTP processing) |


## Basic example

Each TCP or TLS listener must have exactly one target integration. The examples below show the load balancer side of the configuration. [Multi-container workloads](/resources/compute/multi-container-workload) attach to a listener by adding a `network-load-balancer` event with `loadBalancerName`, `listenerPort`, and `containerPort`. A [web service](/resources/compute/web-service) can also provision its own NLB directly through `loadBalancing`.


Example (TypeScript):

```typescript
import { defineConfig, NetworkLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const tcpLb = new NetworkLoadBalancer({
    listeners: [{ protocol: 'TCP', port: 5432 }]
  });

  return {
    resources: { tcpLb }
  };
});
```


With a workload attached, this configuration creates an internet-facing NLB (`interface` defaults to `'internet'`) with a TCP listener on port 5432.

## Listeners

You must define at least one entry in `listeners`; Stacktape creates no default listener. Each listener takes a `protocol` (`TCP` or `TLS`) and a `port`:

- **TCP**: forwards raw TCP traffic without touching TLS. Use this when your container terminates TLS itself (including mutual TLS), or for private VPC traffic that doesn't need load-balancer TLS.
- **TLS**: terminates TLS at the NLB and forwards plaintext TCP to the container. Every TLS listener needs a certificate, resolved in order from `customCertificateArns` on the listener, `customCertificateArn` or the ACM certificate requested with [`stacktape domain add`](/cli/domain-add) on `customDomains`, or the Console `*.stacktape-app.com` default certificate.


Example (TypeScript):

```typescript
import { defineConfig, NetworkLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const mqttBroker = new NetworkLoadBalancer({
    customDomains: [{ domainName: 'mqtt.example.com' }],
    listeners: [
      { protocol: 'TCP', port: 1883 },
      { protocol: 'TLS', port: 8883 }
    ]
  });

  return {
    resources: { mqttBroker }
  };
});
```


This NLB exposes plaintext MQTT on port 1883 and TLS-encrypted MQTT on port 8883. One NLB can have multiple listeners on different ports, each with its own protocol, certificates, and IP allowlist.

To use TLS without `customDomains`, pass an ACM certificate ARN from the stack's region in `customCertificateArns` on the listener:


Example (TypeScript):

```typescript
import { defineConfig, NetworkLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const grpcLb = new NetworkLoadBalancer({
    listeners: [
      {
        protocol: 'TLS',
        port: 443,
        customCertificateArns: ['arn:aws:acm:us-east-1:123456789:certificate/abc-123']
      }
    ]
  });

  return {
    resources: { grpcLb }
  };
});
```


## Custom domains

Attach your own domain (such as `mqtt.example.com`) with `customDomains`. For Route 53 DNS, run [`stacktape domain add`](/cli/domain-add) to set up the [Route 53 hosted zone](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/hosted-zones-working-with.html) and request certificates. If you just created the zone, run the command again once your nameservers point to Route 53. Wait until ACM shows **Issued** before deploying. Stacktape creates the Route 53 alias records and attaches the issued certificates to any TLS listeners.


Example (TypeScript):

```typescript
import { defineConfig, NetworkLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const tcpLb = new NetworkLoadBalancer({
    customDomains: [{ domainName: 'tcp.example.com' }, { domainName: 'mqtt.example.com' }],
    listeners: [{ protocol: 'TLS', port: 8883 }]
  });

  return {
    resources: { tcpLb }
  };
});
```


You can list multiple domains on one NLB. If you manage DNS outside Route 53 (for example, at Cloudflare), set both `disableDnsRecordCreation: true` and `customCertificateArn` (pointing to an ACM certificate in the stack's region); the deploy rejects `disableDnsRecordCreation` without `customCertificateArn`.

See [Custom domains](/resources/networking/custom-domains) for external DNS setup and certificate rules.

## Access control

### Internet vs internal

`interface` defaults to `'internet'` (publicly reachable). Set `interface: 'internal'` for a VPC-only NLB (such as an internal gRPC endpoint). Without `whitelistIps`, an internal listener allows the VPC CIDR in a dedicated VPC. In Stacktape's shared network it allows only the stage's security group.


Example (TypeScript):

```typescript
import { defineConfig, NetworkLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const internalLb = new NetworkLoadBalancer({
    interface: 'internal',
    listeners: [{ protocol: 'TCP', port: 50051 }]
  });

  return {
    resources: { internalLb }
  };
});
```


### IP whitelisting

Set `whitelistIps` on a listener to restrict ingress to specific IPs or CIDR ranges. Internet-facing listeners allow all IPv4 addresses by default.


Example (TypeScript):

```typescript
import { defineConfig, NetworkLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const dbProxy = new NetworkLoadBalancer({
    listeners: [
      {
        protocol: 'TCP',
        port: 5432,
        whitelistIps: ['203.0.113.0/24', '198.51.100.42/32']
      }
    ]
  });

  return {
    resources: { dbProxy }
  };
});
```


`whitelistIps` is set per listener, so each port can have its own allowlist in CIDR notation (`/32` for a single IP, `/24` for a 256-address block). Because NLB operates at Layer 4 and cannot attach a [web application firewall](/resources/security/web-application-firewall), `whitelistIps` is its only load-balancer-level access control; for rate limiting, geo-blocking, or bot filtering, use an [Application Load Balancer](/resources/networking/application-load-balancer).

## Referenceable parameters


## Referenceable Parameters: `network-load-balancer`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domain` | default domain name of load balancer | `$ResourceParam("<<resource-name>>", "domain")` |
| `customDomains` | Comma-separated list of custom domain names assigned to the Load balancer (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomains")` |


## API Reference


### Definition: `NetworkLoadBalancerProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/network-load-balancer` with definition name `NetworkLoadBalancerProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `listeners` | yes | `Array<NetworkLoadBalancerListener>` | - |
| `customDomains` | no | `option-1 \| option-2` | - |
| `interface` | no | `string: "internal" \| "internet"` | `internet` |


## FAQ

### How much does AWS Network Load Balancer cost?

AWS NLB charges a flat hourly fee (varying by region) plus Load Balancer Capacity Units (LCUs) based on new connections, active connections, and processed bytes. Unlike [HTTP API Gateway](/resources/networking/http-api-gateway), an NLB bills every hour even at zero traffic.

### When should I use a Network Load Balancer vs an Application Load Balancer?

Use a Network Load Balancer for MQTT, gRPC with TLS pass-through, custom TCP protocols, or game servers. Use an [Application Load Balancer](/resources/networking/application-load-balancer) for HTTP and HTTPS workloads so you get path/host/header routing, CDN attachment, and WAF support.

### Can I expose multiple ports on a single Network Load Balancer?

Yes. Add multiple entries to `listeners`, each with its own port, protocol, certificates, and `whitelistIps`. Target integrations bind to a specific listener via `listenerPort`.

### How do container workloads connect to a Network Load Balancer?

Add a `network-load-balancer` event to a container inside a [multi-container workload](/resources/compute/multi-container-workload) with `loadBalancerName`, `listenerPort`, and `containerPort`.

### Why can't I restrict NLB access with a web application firewall?

An NLB forwards TCP traffic without inspecting HTTP requests. Stacktape doesn't offer [CDN](/resources/networking/cdn) or [web application firewall](/resources/security/web-application-firewall) attachment on an NLB. Use `whitelistIps` on each listener for IP filtering, or switch to an [Application Load Balancer](/resources/networking/application-load-balancer) for HTTP workloads that need WAF rules.
