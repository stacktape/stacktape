# PrebuiltImageBjPackagingProps API Reference

Configures a pre-built container image.

## TypeScript definition

```typescript
type PrebuiltImageBjPackagingProps = {
  /** The name or URL of the container image. */
  image: string;
  /** A command to be executed when the container starts. */
  command?: Array<string>;
};
```

## Property: `image`

- Required: yes
- Type: `string`

The name or URL of the container image.

## Property: `command`

- Required: no
- Type: `Array<string>`

A command to be executed when the container starts.

This overrides the `CMD` instruction in the Dockerfile.

Example: `['/app/start.sh']`
