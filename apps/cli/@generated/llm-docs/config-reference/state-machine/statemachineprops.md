# StateMachineProps API Reference

Resource type: `state-machine`

## TypeScript definition

```typescript
import type { StateMachineDefinition } from 'stacktape';

type StateMachineProps = {
  /** The workflow definition in [Amazon States Language (ASL)](https://states-language.net/spec.html). */
  definition: StateMachineDefinition;
};
```

## Property: `definition`

- Required: yes
- Type: `StateMachineDefinition`

The workflow definition in [Amazon States Language (ASL)](https://states-language.net/spec.html).
