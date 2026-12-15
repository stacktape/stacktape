# ContainerWorkloadLoadBalancerIntegrationProps API Reference

## TypeScript definition

```typescript
import type { LbHeaderCondition, LbQueryParamCondition } from 'stacktape';

type ContainerWorkloadLoadBalancerIntegrationProps = {
  /** The container port that will receive traffic from the load balancer. */
  containerPort: number;
  /** The name of the Application Load Balancer. */
  loadBalancerName: string;
  /** The priority of this integration rule. */
  priority: number;
  /** A list of header conditions that the request must match. */
  headers?: Array<LbHeaderCondition>;
  /** A list of hostnames that will trigger this integration. */
  hosts?: Array<string>;
  /** The port of the load balancer listener to attach to. */
  listenerPort?: number;
  /** A list of HTTP methods that will trigger this integration. */
  methods?: Array<string>;
  /** A list of URL paths that will trigger this integration. */
  paths?: Array<string>;
  /** A list of query parameter conditions that the request must match. */
  queryParams?: Array<LbQueryParamCondition>;
  /** A list of source IP addresses (in CIDR format) that are allowed to trigger this integration. */
  sourceIps?: Array<string>;
};
```

## Property: `containerPort`

- Required: yes
- Type: `number`

The container port that will receive traffic from the load balancer.

## Property: `loadBalancerName`

- Required: yes
- Type: `string`

The name of the Application Load Balancer.

This must reference a load balancer defined in your Stacktape configuration.

## Property: `priority`

- Required: yes
- Type: `number`

The priority of this integration rule.

Load balancer rules are evaluated in order from the lowest priority to the highest.
The first rule that matches an incoming request will handle it.

## Property: `headers`

- Required: no
- Type: `Array<LbHeaderCondition>`

A list of header conditions that the request must match.

All header conditions must be met for the request to be routed.

## Property: `hosts`

- Required: no
- Type: `Array<string>`

A list of hostnames that will trigger this integration.

The hostname is parsed from the `Host` header of the request.
Wildcards (`*` and `?`) are supported.

Example: `api.example.com`, `*.myapp.com`

## Property: `listenerPort`

- Required: no
- Type: `number`

The port of the load balancer listener to attach to.

You only need to specify this if the load balancer uses custom listeners.

## Property: `methods`

- Required: no
- Type: `Array<string>`

A list of HTTP methods that will trigger this integration.

Example: `GET`, `POST`, `DELETE`

## Property: `paths`

- Required: no
- Type: `Array<string>`

A list of URL paths that will trigger this integration.

The request will be routed if its path matches any of the paths in this list.
The comparison is case-sensitive and supports `*` and `?` wildcards.

Example: `/users`, `/articles/*`

## Property: `queryParams`

- Required: no
- Type: `Array<LbQueryParamCondition>`

A list of query parameter conditions that the request must match.

All query parameter conditions must be met for the request to be routed.

## Property: `sourceIps`

- Required: no
- Type: `Array<string>`

A list of source IP addresses (in CIDR format) that are allowed to trigger this integration.

**Note:** If the client is behind a proxy, this will be the IP address of the proxy.
