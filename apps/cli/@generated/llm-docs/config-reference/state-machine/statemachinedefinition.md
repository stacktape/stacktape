# StateMachineDefinition API Reference

Resource type: `state-machine`

## TypeScript definition

```typescript
type StateMachineDefinition = {
  /** The name of the state to start the execution at. */
  StartAt: string;
  /** An object containing the states of the state machine. */
  States: unknown;
  /** A human-readable description of the state machine. */
  Comment?: string;
  /** The maximum time, in seconds, that a state machine can run. */
  TimeoutSeconds?: number;
  /** The version of the Amazon States Language. */
  Version?: string;
};
```

## Property: `StartAt`

- Required: yes
- Type: `string`

The name of the state to start the execution at.

## Property: `States`

- Required: yes
- Type: `unknown`

An object containing the states of the state machine.

## Property: `Comment`

- Required: no
- Type: `string`

A human-readable description of the state machine.

## Property: `TimeoutSeconds`

- Required: no
- Type: `number`

The maximum time, in seconds, that a state machine can run.

## Property: `Version`

- Required: no
- Type: `string`

The version of the Amazon States Language.
