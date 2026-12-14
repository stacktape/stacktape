# DatadogLogForwardingProps API Reference

## TypeScript definition

```typescript
type DatadogLogForwardingProps = {
  /** Your Datadog API key. Store as `$Secret()` for security. */
  apiKey: string;
  /** Datadog endpoint. Use the EU URL if your account is in the EU region. */
  endpointUrl?: string;
};
```

## Property: `apiKey`

- Required: yes
- Type: `string`

Your Datadog API key. Store as `$Secret()` for security.

## Property: `endpointUrl`

- Required: no
- Type: `string`
- Default: `https://aws-kinesis-http-intake.logs.datadoghq.com/v1/input`

Datadog endpoint. Use the EU URL if your account is in the EU region.
