# Stacktape cost findings

This package owns what `stacktape cost` and the Console's daily analysis share: the finding format, the rules that turn
a stage snapshot into findings, and the repricing of a stage with findings applied together.

- Subpath exports only, no barrel. `./findings` has no dependencies.
- Rules are pure and synchronous; prices arrive already resolved to regional rates.
- `./stage-reads` says what a scan reads and how a response becomes facts, and `./stage-scan` runs one stage from its
  stack to findings and totals. Both send nothing themselves: each caller passes a `send` over its own AWS SDK clients
  (the CLI with the user's credentials, the Console with the connection's read-only role) that runs only
  `COST_SCAN_OPERATIONS`, and passes the price source and `@stacktape/pricing`'s estimator. So the CLI and the Console
  read, price and judge a stage the same way; a new read goes into `COST_SCAN_OPERATIONS` on purpose.
- The package imports no npm module and does not import `@stacktape/pricing`, whose sources do not compile under this
  package's stricter settings; it describes the parts of the estimate it reads as types.
- A finding holds allowlisted scalars only. Never copy a describe response, an environment value or a tag value into a
  finding, a log or telemetry.
- A rule with too little data returns nothing or an `investigate` finding with a null saving. It never guesses.
- Totals come from repricing the stage with compatible findings applied together, never from adding up savings.
- A rule that changes its evidence or maths bumps its `ruleVersion`. A change to the finding shape bumps
  `FINDING_FORMAT_VERSION`; the Console stores findings and the CLI prints them for agents.
