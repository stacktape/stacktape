# RateBasedStatement API Reference

Limit the number of requests from one IP address in a 5-minute window.

Resource type: `web-app-firewall`

## TypeScript definition

```typescript
import type { RateBasedStatementProps } from 'stacktape';

type RateBasedStatement = {
  properties: RateBasedStatementProps;
};
```

## Property: `properties`

- Required: yes
- Type: `RateBasedStatementProps`
