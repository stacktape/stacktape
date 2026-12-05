# Maintainer documentation

Use the document that owns the decision or procedure. Keep these guides current when their behavior changes.
`pnpm check:docs` validates local links in maintainer guides and instructions; the docs-site build owns product-content
links. Private Console links are checked when the submodule is initialized.

| Need                                                                 | Document                                                                                                       |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Repository boundaries and ownership                                  | [Architecture](architecture.md)                                                                                |
| Local tools, applications and development commands                   | [Development](development.md)                                                                                  |
| Choosing tests for the current change                                | [Short testing policy](testing.md)                                                                             |
| Target coverage per application, workload and environment            | [Testing strategy](testing/strategy.md)                                                                        |
| Slice registry, tiers and measuring a slice with faults              | [Slices, tiers and fault checks](testing/overhaul.md)                                                          |
| Running private quality discovery and consuming validated findings   | [Quality loop and agent queue](testing/quality-loop.md)                                                        |
| Existing test helpers, helpers to build and browser conventions      | [Test helpers and E2E conventions](testing/e2e.md)                                                             |
| Packaging, runtime artifacts and layer uploads on MiniStack          | [Packaging acceptance](../apps/cli/scripts/packaging-archives/README.md)                                       |
| Console API, database, browser and shared dev reservation            | [Console testing](testing/console.md)                                                                          |
| Live AWS authorization, ownership, cost and cleanup                  | [Live AWS testing](testing/live-aws.md)                                                                        |
| Running the CLI as a native Windows process from WSL                 | [Windows from WSL](testing/windows-from-wsl.md)                                                                |
| Feature examples or diagnosing runtime acceptance failures           | [Feature recipes](testing/feature-scenarios.md) and [runtime diagnosis](testing/runtime-acceptance.md)         |
| Features that change a customer's stack at run time (sleep, resize)  | [Features that act inside a stack](../apps/cli/src/domain/stacktape-features/README.md)                        |
| Publishing CLI binaries, npm packages and installers                 | [Releasing](releasing.md)                                                                                      |
| Writing release notes: the GitHub release body and the blog post     | [Release notes](release-notes.md)                                                                              |
| Generated files and their source of truth                            | [Generated files](generated-files.md)                                                                          |
| Terminal recordings and code cards for release notes and posts       | [Launch media](../apps/website/media/README.md)                                                                |
| Credential storage and handling                                      | [Secrets](secrets.md)                                                                                          |
| Testing imports and packaging against real projects                  | [Project qualification](project-qualification.md) and its [hardening workflow](hardening-work-instructions.md) |
| Console browser identities, reusable fixtures and live test commands | [Console E2E setup](../apps/console/e2e/README.md) (private)                                                   |

## Internal v4 planning

These documents live in the optional private Console repository because they contain internal launch planning for the
whole product. They are not required to build or test a public clone.

- [V4 launch readiness](../apps/console/documents/releases/v4-readiness.md): agents maintain concrete production
  migration, configuration, publication and cutover actions discovered during their work.
- [Owner's v4 checklist](../apps/console/documents/releases/v4-product-checklist.md): the owner writes the remaining
  product, documentation, website and UX priorities.

## Where task results belong

Keep reusable tests and fixtures in source control, and operational procedures beside the code that owns them. Put
per-run logs, screenshots where permitted, resource IDs and recovery state in ignored `.stacktape/` task files or CI
artifacts. Summarize the outcome and limitations in the task handoff or commit/PR description. If another task needs
that evidence, supply its location and source/artifact revision; an unavailable local file is not proof of a pass.

Do not add a new committed session diary, completed acceptance checklist or continuation document for each task. Move an
outstanding v4 launch action into the shared launch checklist, and move a reusable lesson into its existing guide.
Historical task documents can be recovered from Git when needed; they do not define today's release requirements.
