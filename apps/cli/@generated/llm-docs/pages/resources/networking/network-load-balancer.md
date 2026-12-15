# Network Load Balancer

Creates an AWS Network Load Balancer (NLB) that forwards Layer 4 TCP and TLS traffic to container workloads with no HTTP parsing overhead. Use it for MQTT brokers, gRPC with TLS pass-through, database proxies, or game servers.


## When to use

- **MQTT brokers**: IoT devices over TCP (port 1883) or TLS (port 8883).
- **Game servers**: custom binary protocols over TCP.
- **gRPC with TLS pass-through**: pass the TLS connection straight to your container on a TCP listener.
- **Database proxies**: expose PgBouncer or ProxySQL behind a stable endpoint.
- **Custom TCP protocols**: message brokers or proprietary wire protocols.

## When NOT to use

- **HTTP/HTTPS APIs or web apps**: use an [Application Load Balancer](/resources/networking/application-load-balancer) or [HTTP API Gateway](/resources/networking/http-api-gateway).
- **Lambda-backed APIs**: NLB targets container workloads only.
- **CDN, WAF, or gradual deployments**: NLB doesn't support [CDN](/resources/networking/cdn), [WAF](/resources/security/web-application-firewall), or gradual deployments. Use an [Application Load Balancer](/resources/networking/application-load-balancer) instead.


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

Each TCP or TLS listener must have one target integration. Attach a [multi-container workload](/resources/compute/multi-container-workload) with a `network-load-balancer` event (`loadBalancerName`, `listenerPort`, `containerPort`), or let a [web service](/resources/compute/web-service) create its own NLB via `loadBalancing`.


Example (TypeScript):

```typescript
import { defineConfig, NetworkLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const tcpLb = new NetworkLoadBalancer({
    listeners: [{ protocol: 'TCP', port: 5432 }]
  });

  return {
    resources: {
      tcpLb
    }
  };
});
```


`interface` defaults to `'internet'`.

## Listeners

Define at least one listener in `listeners` (Stacktape creates no default listener):

- **`TCP`**: forwards raw TCP untouched. Use when your container terminates TLS (including mTLS) or for private VPC traffic.
- **`TLS`**: terminates TLS at the NLB and forwards plaintext TCP to the container. Certificates resolve in order: `customCertificateArns` on the listener, certificates from `customDomains`, or the default `*.stacktape-app.com` certificate (without a Stacktape account, set `customDomains` or `customCertificateArns`; see [Without an account](/without-an-account/overview)).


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
    resources: {
      mqttBroker
    }
  };
});
```


To terminate TLS without `customDomains`, pass a regional ACM certificate ARN in `customCertificateArns`:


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
    resources: {
      grpcLb
    }
  };
});
```


## Custom domains

Add your root domain under **Configuration → Domains** in the Console (or run [`stacktape domain add`](/cli/domain-add) in the CLI) and wait until its status shows **Ready** before deploying. Stacktape creates the Route 53 alias records and attaches issued regional certificates to any TLS listeners.


Example (TypeScript):

```typescript
import { defineConfig, NetworkLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const tcpLb = new NetworkLoadBalancer({
    customDomains: [{ domainName: 'tcp.example.com' }, { domainName: 'mqtt.example.com' }],
    listeners: [{ protocol: 'TLS', port: 8883 }]
  });

  return {
    resources: {
      tcpLb
    }
  };
});
```


For DNS outside Route 53, set both `disableDnsRecordCreation: true` and a regional `customCertificateArn` (deploy rejects `disableDnsRecordCreation` without `customCertificateArn`). See [Custom domains](/resources/networking/custom-domains).

## Access control

### Internet vs internal

`interface` defaults to `'internet'`. Set `interface: 'internal'` for VPC-only access. Without `whitelistIps`, an internal listener allows the VPC CIDR in a dedicated VPC, or only the stage's security group in Stacktape's shared network.


Example (TypeScript):

```typescript
import { defineConfig, NetworkLoadBalancer } from 'stacktape';
export default defineConfig(() => {
  const internalLb = new NetworkLoadBalancer({
    interface: 'internal',
    listeners: [{ protocol: 'TCP', port: 50051 }]
  });

  return {
    resources: {
      internalLb
    }
  };
});
```


### IP whitelisting

Internet-facing listeners allow all IPv4 addresses by default. Restrict ingress per listener with CIDR blocks in `whitelistIps`. Because NLB works at Layer 4 and doesn't support WAF, `whitelistIps` is its only load-balancer-level access control.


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
    resources: {
      dbProxy
    }
  };
});
```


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
| `customDomains` | no | `string[] \| DomainConfiguration[]` | - |
| `interface` | no | `string: "internal" \| "internet"` | `internet` |


## FAQ

### How much does an AWS Network Load Balancer cost?

NLB bills a flat hourly fee (varying by region) plus LCU charges based on new connections, active connections, and processed bytes. Unlike [HTTP API Gateway](/resources/networking/http-api-gateway), it bills every hour even at zero traffic.

### Can I expose multiple ports on one Network Load Balancer?

Yes. Add multiple entries to `listeners`, each with its own port, protocol, certificates, and `whitelistIps`. Each container integration binds to one listener via `listenerPort`.

### Why can't I attach a WAF to an NLB?

NLB forwards raw TCP at Layer 4 without inspecting HTTP requests, so neither [WAF](/resources/security/web-application-firewall) nor [CDN](/resources/networking/cdn) attaches to it. Use `whitelistIps` per listener for IP filtering, or use an [Application Load Balancer](/resources/networking/application-load-balancer) for HTTP workloads.
