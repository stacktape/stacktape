# Stacktape agent guide

## Repository model

This is the public Stacktape monorepo. `apps/console` is a private Git submodule containing the Console API and UI.
Public clones must install, test, build, and produce release artifacts without that submodule.

- `apps/*` are runnable products: CLI, documentation, init wizard, website, VS Code extension, and the private Console.
- `packages/*` are capabilities with real consumers. Packages never import applications.
- Public code never imports private Console source.
- [`docs/architecture.md`](docs/architecture.md) describes package ownership and dependency direction.

Do not create a package, abstraction, compatibility layer, or generic `shared`/`utils` area without a concrete current
need. Prefer the simplest complete implementation. Stacktape v4 may make deliberate breaking changes; do not preserve
obsolete v3 behavior by default.

## Business context for every task

At the start of every session, when the private Console submodule is available, read all documents in
[`apps/console/documents/business`](apps/console/documents/business), including nested documents, in full once per
session. This applies to every task, including tests, infrastructure, refactoring and documentation. Understand the
customers, personas, product philosophy and business constraints before choosing what to build or verify; reading only
the product principles or a summary is insufficient. Public clones without the submodule continue with the available
repository context.

## Before changing code

1. Run `pnpm freshness` (Claude Code runs it at session start). The local checkout may be weeks behind: compare with
   `origin/main` before concluding that something is missing, broken, unfixed or untested.
2. Read the nearest `AGENTS.md` and package manifest.
3. Check Git status here and, when initialized, in `apps/console`. Preserve unrelated changes.
4. Identify generated files, package boundaries, and behavior that the change can affect.
5. Read [`docs/testing.md`](docs/testing.md) once per session. Run `pnpm test:plan` (or
   `pnpm test:plan -- --since=<ref>`) and choose tests for the affected behavior and integrations.
6. Run focused checks while working and the relevant repository gate before handoff.

## Documentation and v4 launch work

Use [the maintainer documentation index](docs/README.md) to find the owning guide. Keep reusable procedures there and
per-run results in the task handoff or ignored evidence files; do not create committed session diaries or completed
acceptance checklists.

When the private submodule is available, read [V4 launch readiness](apps/console/documents/releases/v4-readiness.md) for
launch dependencies relevant to your task, and apply the owner's
[product principles](apps/console/documents/business/05-product-principles.md) to every product decision instead of
deciding them again. Before handoff, add or update a concrete migration, external configuration, publication or cutover
action your work requires at launch. Include its timing, owning code/procedure and completion check. Deduplicate
existing items; ordinary feature TODOs and speculative hardening do not belong there.

[My v4 checklist](apps/console/documents/releases/v4-product-checklist.md) belongs to the owner. Agents must not add,
rewrite, reorder or check off its items unless asked to maintain that document. Neither checklist authorizes production
actions. Public clones can work without these private planning files.

## Workspace commands

Use pnpm for workspace orchestration and Bun where package scripts already use it.

```sh
pnpm install --frozen-lockfile
pnpm check:public       # works without apps/console
pnpm check:integrated   # includes the private submodule
pnpm fmt
pnpm lint
pnpm typecheck
pnpm test
```

Lint problems that existed when a rule was switched on are recorded in `eslint-suppressions.json`; never add to it.
After fixing recorded problems, run `pnpm lint --prune-suppressions` and commit the smaller record
([Lint](docs/development.md#lint)). Claude Code checks your changed files when you stop; Codex and other agents without
that hook run `node scripts/workspace/agent-check.ts` before handoff and fix what it reports.

Type checks use `bun check`, Bun's TypeScript 7 checker. Checking a package takes one or two seconds, so run
`pnpm --filter <package> run typecheck` after each edit instead of batching. Above 50 errors, `bun check` groups
identical ones; `--all` lists each. Do not run bare `bun check` at the repository root: Bun runs the root `check`
script, the full gate, instead.

[`docs/development.md`](docs/development.md) covers local apps and the source-built CLI. Real AWS tests are opt-in and
documented in [`apps/cli/scripts/real-aws/README.md`](apps/cli/scripts/real-aws/README.md).
[`docs/testing.md`](docs/testing.md) is the short canonical testing policy. Read only the linked procedures relevant to
the work; packaging, Console, live-AWS and runtime details are loaded when needed.

Prefer isolated Console API/PostgreSQL/browser fixtures when they cover the changed behavior. They do not require
shared-dev access or a reservation. For work that needs the shared dev data plane, `pnpm dev:console:ui` is only for UI
changes supported by the deployed dev API. Use `pnpm dev:console` when shared-dev testing needs changed API code: it
runs the UI and API locally while deployed dev Lambdas continue to handle webhooks and background work.

Shared dev deployments, migrations and full local API sessions require a task-owned `console:dev:reservation`, held
through testing and cleanup. Follow the [reservation procedure](docs/testing/console.md#shared-dev-reservation); do not
reuse another task's ID or bypass the guard with raw CLI/AWS calls. The `stacktape-dev` AWS account also hosts
production and is not disposable.

## Architecture and code

- Keep applications as composition roots. Extract only stable, reusable capabilities into packages.
- Use explicit package subpath exports. Do not add re-export-only barrel modules.
- Avoid hidden work at module import time.
- Validate I/O at the boundary and use narrow types across boundaries. Do not use `any` to bridge them.
- Preserve CloudFormation logical IDs, physical names, artifact hashes, IAM scope, and replacement-sensitive properties
  unless the task intentionally changes them.
- Keep anonymous, API-key, AWS-identity, and Console-session tRPC surfaces separately typed and enforced at runtime.
- Public tRPC schemas live in `packages/console-api`; private Console routers may infer types directly inside the
  submodule.
- Shared UI belongs in `packages/ui-react` only when it has a real second consumer. Components stay router-neutral and
  use explicit subpath exports. Shared visual values belong in `packages/design-tokens`.

The dependency and cycle rules run through `pnpm check:architecture`. Do not silence a new violation by refreshing the
known-violations file.

## Generated files

[`docs/generated-files.md`](docs/generated-files.md) defines ownership and output classes.

- Never hand-edit generated output.
- Run the owner's non-mutating `generate:check` after changing canonical input.
- Review generated diffs instead of accepting regeneration only to make CI pass.
- Do not commit caches, `*.tsbuildinfo`, release directories, or ignored materializations.

## Tests and external systems

Normal test commands must fail closed rather than contact AWS. The repository owner has authorized agents to run
development-only Console deployments, `devlocal` refreshes, test AMI builds, and explicitly named disposable AWS stacks
without asking for every run. These operations must verify the account and region, use unique owned resources, minimize
expensive resource lifetime, record recovery state, clean up after success or failure, and verify deletion. Production
deployment, migration, publishing, and credential rotation still require explicit authorization.

Never print, copy, commit, or document secret values. Prisma production changes use migrations and
`prisma migrate deploy`; do not use destructive schema push options.

For a Console schema change, commit an append-only migration under `apps/console/api/prisma/migrations`, update the
adoption ledger in `apps/console/api/scripts/migrate-db.ts`, and run the migration-history tests. Apply it to the shared
dev database with `pnpm migrate:console:dev`. Run `pnpm migrate:console` only with explicit production authorization;
normal Console deployments already run that migration path automatically.

## Git and Console

For work spanning both repositories:

1. Commit and push Console changes inside `apps/console`.
2. Run `pnpm console:pointer:verify` from the public root.
3. Commit the public changes and updated submodule pointer separately.

Use worktrees provided by Codex, Claude Code or T3 Code. Do not add repository-specific worktree lifecycle scripts.
Never treat a submodule pointer as generated noise, and do not rewrite shared history without explicit approval.

Keep work on current code:

- Make code changes in a worktree based on `origin/main`. The main checkout stays clean on `main` so it can
  fast-forward; do not leave uncommitted work there.
- T3 `delegate_task` worktrees branch from your current `HEAD`. Bring your branch up to date before delegating, and pass
  `startFromOrigin: true` to `t3_thread_launch`.
- Start Console work inside `apps/console` from the Console `origin/main`, not from the recorded pointer, which can lag.
- Rebase on or merge `origin/main` before final testing, reviews and opening or merging a PR.

Pull requests are squash-merged (`gh pr merge --squash`), and their branches are deleted on merge. The PR title becomes
the commit on `main`, so make it a plain summary of the change. Follow the
[pull request template](.github/pull_request_template.md).

## Communication

At the start of every agent session, before the first user-facing update or response, read `.agents/skills/wtf/SKILL.md`
completely and apply it to all user-facing writing. This requirement applies automatically; `$wtf` in Codex or `/wtf` in
Claude Code can reapply the guide explicitly.
