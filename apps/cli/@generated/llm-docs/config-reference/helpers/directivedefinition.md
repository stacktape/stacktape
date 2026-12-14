# DirectiveDefinition API Reference

## TypeScript definition

```typescript
type DirectiveDefinition = {
  /** File Path */
  filePath: string;
  /** Directive Name */
  name: string;
};
```

## Property: `filePath`

- Required: yes
- Type: `string`

File Path

The path to the file where the directive is defined, in the format `{file-path}:{handler}`.

If the `{handler}` is omitted:

For `.js` and `.ts` files, the `default` export is used.
For `.py` files, the `main` function is used.

## Property: `name`

- Required: yes
- Type: `string`

Directive Name

The name of the custom directive.
