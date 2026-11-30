# @stacktape/workflows

The npm package that application code uses to start durable workflow runs and answer callbacks. It is published; the
other packages in this repository are private.

- Runtime dependencies: none. `@aws-sdk/client-lambda` is a peer dependency (3.943.0 is the first version with
  `DurableExecutionName` and the callback commands). Keep the package one small ESM module with types.
- The environment variable name must match `injectedParameterEnvVarName(name, 'arn')` from
  `@stacktape/naming/injected-parameter-names`; the test compares them. The package cannot depend on `@stacktape/naming`
  at runtime because that package is private.
- `src/index.type-test.ts` is compiled by `typecheck`; it proves the payload type comes from the workflow function.
- `build` writes `dist/` for publishing; workspace consumers import `src/index.ts`.
- `src/rerun.ts` (`./rerun`) is the rerun ID rule the CLI and the Console share. It is workspace-only: it is not in
  `publishConfig.exports` or the build, because application code never needs it.
