# Stacktape cost findings

This package owns what `stacktape cost` and the Console's daily analysis share: the finding format, the rules that turn
a stage snapshot into findings, and the repricing of a stage with findings applied together.

- Subpath exports only, no barrel. `./findings` has no dependencies.
- Rules are pure and synchronous. AWS reads stay in each caller's adapter (the CLI with the user's credentials, the
  Console API with the assumed role); prices arrive already resolved to regional rates.
- A finding holds allowlisted scalars only. Never copy a describe response, an environment value or a tag value into a
  finding, a log or telemetry.
- A rule with too little data returns nothing or an `investigate` finding with a null saving. It never guesses.
- Totals come from repricing the stage with compatible findings applied together, never from adding up savings.
- A rule that changes its evidence or maths bumps its `ruleVersion`. A change to the finding shape bumps
  `FINDING_FORMAT_VERSION`; the Console stores findings and the CLI prints them for agents.
