# ContainerWorkloadServiceConnectIntegrationProps API Reference

## TypeScript definition

```typescript
type ContainerWorkloadServiceConnectIntegrationProps = {
  /** The container port to open for service-to-service communication. */
  containerPort: number;
  /** An alias for this service, used for service discovery. */
  alias?: string;
  /** The protocol used for service-to-service communication. */
  protocol?: "grpc" | "http" | "http2";
};
```

## Property: `containerPort`

- Required: yes
- Type: `number`

The container port to open for service-to-service communication.

## Property: `alias`

- Required: no
- Type: `string`

An alias for this service, used for service discovery.

Other resources in the stack can connect to this service using a URL like `protocol://alias:port` (e.g., `http://my-service:8080`).
By default, the alias is derived from the resource and container names (e.g., `my-resource-my-container`).

## Property: `protocol`

- Required: no
- Type: `string: "grpc" | "http" | "http2"`

The protocol used for service-to-service communication.

Specifying the protocol allows AWS to capture protocol-specific metrics, such as the number of HTTP 5xx errors.
