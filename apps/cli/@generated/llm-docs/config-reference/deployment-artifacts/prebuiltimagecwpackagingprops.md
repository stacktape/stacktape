# PrebuiltImageCwPackagingProps API Reference

Configures a pre-built container image.

## TypeScript definition

```typescript
type PrebuiltImageCwPackagingProps = {
  /** The name or URL of the container image. */
  image: string;
  /** A command to be executed when the container starts. */
  command?: Array<string>;
  /** A script to be executed when the container starts. */
  entryPoint?: Array<string>;
  /** The ARN of a secret containing credentials for a private container registry. */
  repositoryCredentialsSecretArn?: string;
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

## Property: `entryPoint`

- Required: no
- Type: `Array<string>`

A script to be executed when the container starts.

This overrides the `ENTRYPOINT` instruction in the Dockerfile.

## Property: `repositoryCredentialsSecretArn`

- Required: no
- Type: `string`

The ARN of a secret containing credentials for a private container registry.

The secret must be a JSON object with `username` and `password` keys.
You can create secrets using the `stacktape secret set` command.
