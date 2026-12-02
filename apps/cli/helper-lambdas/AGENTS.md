# Helper Lambdas

Stacktape deploys these CLI-owned artifacts into every customer account that needs them:

- `stacktapeServiceLambda` for custom resources and maintenance;
- `batchJobTriggerLambda`;
- `cdnOriginRequestLambda` and `cdnOriginResponseLambda` at the CloudFront edge.

Two more are deployed only into a stack whose config uses a feature that acts inside it (sleep, database auto-resize,
spend protection):

- `stp_stageCheck` (folder `stageCheck`), the function a rule invokes every five minutes;
- one durable workflow per feature. `stp_example` (folder `exampleInternalWorkflow`) is the model and is used only by
  tests. `stp_stagePower` (folder `stagePower`) puts a stage to sleep and wakes it (`stackConfig.sleep`).
  `stp_spendStop` (folder `spendStop`) stops and undoes for spend protection; its check is `stageCheck/checks/spend`.
  `stp_databaseResize` (folder `databaseResize`) moves a database with `autoResize` to its proposed size with the steps
  of `src/domain/database-resize`; its check is `stageCheck/checks/database-size`.

Their shared code is in `stage-runtime`. They must never be added to a stack that does not use such a feature, and their
code must stay out of `stacktapeServiceLambda`, whose digest is in every stack's template. They are built as ES modules
with the AWS SDK bundled; the durable execution SDK needs both. See
[`src/domain/stacktape-features/README.md`](../src/domain/stacktape-features/README.md).

They stay under the CLI because their source still depends on CLI AWS, configuration and runtime contracts. A separate
workspace package would either depend on an application or duplicate those contracts. Revisit extraction only after the
non-helper dependency closure becomes small and honestly belongs to helper-Lambda runtime behavior.

Wire contracts shared by synthesis and a helper runtime live here. Import them through the existing `@helper-lambdas/*`
alias; do not copy the shape into CLI source.

## Compatibility

The following affect deployed customer infrastructure:

- artifact names and `index.default` handlers;
- target, minification, externals and source-map settings;
- extracted contents and layout;
- per-artifact size limits;
- the content digest used for upload identity.

ZIP bytes can differ because timestamps are not fixed. Compare extracted content.

```sh
pnpm --filter @stacktape/cli run test:helper-lambdas
pnpm --filter @stacktape/cli run test:characterization:helper-lambdas
```
