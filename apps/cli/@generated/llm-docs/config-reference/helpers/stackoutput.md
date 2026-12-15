# StackOutput API Reference

## TypeScript definition

```typescript
type StackOutput = {
  /** Name of the output (used as the key in terminal and stack info file). */
  name: string;
  /** Value to output. Typically a directive like `$ResourceParam('myApi', 'url')`. */
  value: string;
  /** Human-readable description shown alongside the output. */
  description?: string;
  /** Make this output available to other CloudFormation stacks. */
  export?: boolean;
};
```

## Property: `name`

- Required: yes
- Type: `string`

Name of the output (used as the key in terminal and stack info file).

## Property: `value`

- Required: yes
- Type: `string`

Value to output. Typically a directive like `$ResourceParam('myApi', 'url')`.

## Property: `description`

- Required: no
- Type: `string`

Human-readable description shown alongside the output.

## Property: `export`

- Required: no
- Type: `boolean`
- Default: `false`

Make this output available to other CloudFormation stacks.

Exported outputs can be referenced from other stacks using `$CfStackOutput()`.
