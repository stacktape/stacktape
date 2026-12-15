# Stacktape cost findings

This package owns what `stacktape cost` and the Console's daily analysis share: the scan of a stage, the finding format,
what the savings rules read and answer (`./rules-contract`), and the repricing of a stage with findings applied
together.

The rules themselves are not here. They are private and run only in the Console API
(`apps/console/api/src/costs/rules`): the daily analysis calls them directly, and `stacktape cost` sends one stage at a
time to the `stageSavings` procedure.

- Subpath exports only, no barrel. `./findings` has no dependencies.
- `costRulesInputOf` picks what the rules read out of a snapshot, field by field. That is what leaves the user's
  machine, so a new field needs a rule that reads it, the strict schema in `@stacktape/console-api/cost-findings` and
  the list in the docs (`cli/cost`). Released CLIs keep sending their fields: the Console must accept them.
- The rules propose edits without knowing which options the caller's Stacktape version has. `settleFindings` checks each
  with the caller's own config schema and keeps, replaces or drops it.
- Prices arrive already resolved to regional rates.
- `./stage-reads` says what a scan reads and how a response becomes facts, and `./stage-scan` runs one stage from its
  stack to findings and totals. Both send nothing themselves: each caller passes a `send` over its own AWS SDK clients
  (the CLI with the user's credentials, the Console with the connection's read-only role) that runs only
  `COST_SCAN_OPERATIONS`, and passes the price source and `@stacktape/pricing`'s estimator. So the CLI and the Console
  read, price and judge a stage the same way; a new read goes into `COST_SCAN_OPERATIONS` on purpose.
- The package imports no npm module and does not import `@stacktape/pricing`, whose sources do not compile under this
  package's stricter settings; it describes the parts of the estimate it reads as types.
- A finding holds allowlisted scalars only. Never copy a describe response, an environment value or a tag value into a
  finding, a log or telemetry.
- Totals come from repricing the stage with compatible findings applied together, never from adding up savings.
- A change to the finding shape bumps `FINDING_FORMAT_VERSION`; the Console stores findings and the CLI prints them for
  agents.
