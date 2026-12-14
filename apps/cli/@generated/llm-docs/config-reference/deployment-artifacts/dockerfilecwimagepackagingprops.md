# DockerfileCwImagePackagingProps API Reference

Configures an image to be built by Stacktape from a specified Dockerfile.

## TypeScript definition

```typescript
import type { DockerBuildArg } from 'stacktape';

type DockerfileCwImagePackagingProps = {
  /** The path to the build context directory, relative to your Stacktape configuration file. */
  buildContextPath: string;
  /** A list of arguments to pass to the `docker build` command. */
  buildArgs?: Array<DockerBuildArg>;
  /** A command to be executed when the container starts. */
  command?: Array<string>;
  /** The path to the Dockerfile, relative to `buildContextPath`. */
  dockerfilePath?: string;
  /** A script to be executed when the container starts. */
  entryPoint?: Array<string>;
};
```

## Property: `buildContextPath`

- Required: yes
- Type: `string`

The path to the build context directory, relative to your Stacktape configuration file.

## Property: `buildArgs`

- Required: no
- Type: `Array<DockerBuildArg>`

A list of arguments to pass to the `docker build` command.

## Property: `command`

- Required: no
- Type: `Array<string>`

A command to be executed when the container starts.

This overrides the `CMD` instruction in the Dockerfile.

Example: `['/app/start.sh']`

## Property: `dockerfilePath`

- Required: no
- Type: `string`

The path to the Dockerfile, relative to `buildContextPath`.

## Property: `entryPoint`

- Required: no
- Type: `Array<string>`

A script to be executed when the container starts.

This overrides the `ENTRYPOINT` instruction in the Dockerfile.
