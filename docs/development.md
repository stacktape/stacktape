# Development

See [the maintainer documentation index](README.md) for architecture, testing, release procedures and internal v4 plans.

For importer, packaging, runtime, and guarded live-deployment qualification against real or synthetic applications, see
[`project-qualification.md`](project-qualification.md). The repeatable agent workflow is in
[`hardening-work-instructions.md`](hardening-work-instructions.md). Use [`testing.md`](testing.md) to choose the test
boundary for a change and record sufficient evidence.

## Setup and checks

Install Node 24.15 or newer within the Node 24 release line, pnpm 11.17.0, and Bun 1.5.0. Docker is needed for container
and native-dependency packaging (including Next.js image optimization), packaging tests, isolated Console database
tests, and local database emulation. The private `apps/console` submodule is optional for public work. Run
`pnpm test:doctor` to find a missing or mismatched prerequisite before a long check. When the Console doctor reports a
missing Prisma client, run `pnpm --filter @stacktape/console-api-app generate`; the generated client is intentionally
ignored.

```sh
pnpm install --frozen-lockfile
pnpm check:public
pnpm check:integrated   # requires apps/console
pnpm fmt
pnpm lint
pnpm typecheck
pnpm test
```

Use package filters during development, for example `pnpm --filter @stacktape/cli run typecheck`. Type checks run
`bun check` (TypeScript 7 semantics); editors still use the workspace TypeScript 6 language service. Run
`pnpm test:packaging-e2e` before a packaging-sensitive release; it needs Docker and downloads pinned build inputs, but
does not contact AWS.

## Lint

`pnpm lint` runs `bun lint`, Bun's built-in linter, with the rules under `[lint]` in the root `bunfig.toml`. One rule
set applies to every folder, and every rule that is on is an error. Typed in a shell, `bun lint` runs the `lint` script
instead; use `pnpm lint` or `bun lint --no-script`.

`pnpm lint` runs `scripts/workspace/lint.ts`, which:

- creates the ignored generated files that type-aware rules need, such as the Console's Prisma client, when they are
  missing (the first run in a fresh checkout takes about 20 seconds);
- lints the public repository, and the private Console from `apps/console` when it is mounted;
- lints the frontmatter and inline scripts of `.astro` files with `scripts/workspace/lint-astro.ts`, because `bun lint`
  cannot read `.astro` files. Type-aware rules do not run on these blocks.

### Recorded problems

When a rule was switched on, the problems the code already had were recorded in `eslint-suppressions.json`: one at the
root for the public repository and one in `apps/console` for the Console. A recorded problem passes; every new one
fails. Later work fixes the recorded ones, so the record only shrinks.

- After fixing recorded problems, shrink the record and commit it with the fix:

  ```sh
  pnpm lint --prune-suppressions
  ```

  `pnpm lint` fails until you do, with "There are suppressions left that do not occur anymore".

- Never add to the record. Fix a new problem instead, and do not switch a rule off with an `eslint-disable` or
  `@ts-ignore` comment unless the code is right and the rule cannot tell. `pnpm check:lint-record`, part of
  `pnpm check:static`, fails when a rule has more recorded problems than on `origin/main`, or when the code has more
  comments that switch a check off (`eslint-disable`, `oxlint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`,
  and a rule configured in a block comment that starts with `eslint`, whatever level it sets).

- A new rule, and a change to the compiler settings such as turning on a strictness option, find problems in existing
  code without adding any. Those are the cases where the record may grow: record again with `pnpm lint --suppress-all`
  and `pnpm lint --prune-suppressions`, and list the new totals of each repository in `rebaselinedTotals` in
  `scripts/workspace/check-lint-record.ts`. Remove the entries after the change is merged.

`stacktape/no-reimplemented-helper` reports a top-level function with the name and the body of one that the same
package, or an export of a workspace package it depends on, already has. Import the existing function instead of copying
it. Tests, fixtures and starter projects may keep their own copies. It also reports a function that is not exported and
has the name of a function that another module of the package exports, at least three other files import from there, and
the file could import itself (product code is not told about a name that only scripts share): import that one if it does
the same job, or give the new one another name. The rule never points at a module whose import would close a cycle,
through aliases and other modules too, or would load code where it is not loaded now: a module the package loads with
`import()`, such as a lazy page, or one that only such modules load, unless everything that loads the file loads it too.

`bun lint` reads the record nearest to its working directory, so lint a Console file from `apps/console`, or use
`pnpm lint`.

### Hooks

The pre-commit hook runs `bun fmt --staged`, `bun lint --staged --fix` and the `.astro` check on the files being
committed. Before it lints, it creates missing generated files the same way `pnpm lint` does
(`scripts/workspace/lint-type-inputs.ts`), so a commit right after `pnpm install` is checked like any other.

Claude Code runs `scripts/workspace/agent-check.ts` when an agent stops: it lints and type checks the files with
uncommitted changes, `.astro` files included, reports only problems in those files, and sends the agent back once to fix
them. When the session starts, a hook notes which files already had uncommitted changes; the stop check leaves those out
unless the session changed them, so an agent in a shared checkout is not sent to fix another session's work. Other
agents run `node scripts/workspace/agent-check.ts` before they hand off. It checks every uncommitted file, and its
message tells them to fix only the files they changed.

## Run an application

There is no root `dev` command because the applications do not form one useful process.

```sh
pnpm dev:cli version    # build and run one CLI command from source
pnpm dev:console       # Console API and UI through Stacktape dev mode
pnpm dev:console:ui    # UI only at http://localhost:4000, using the deployed dev API
pnpm dev:docs           # documentation at http://localhost:9001
pnpm dev:website
pnpm dev:vscode-extension # rebuild the VS Code extension on changes
pnpm dev:wizard-ui      # rebuild the init wizard on changes
```

`dev:cli` asks Turbo to materialize the helper Lambdas and init UI before Bun runs the command. Turbo reuses those
outputs until their inputs change. The command runs with `apps/cli` as its working directory, so relative config paths
start there.

Only the bare `pnpm dev:cli mcp` starts the stdio MCP server straight from source, with nothing else on stdout.
`mcp --help`, `mcp add` and `mcp remove` run through the built CLI like every other command.

For extension work, run `pnpm dev:vscode-extension`, then launch an Extension Development Host from VS Code with
`apps/vscode-extension` as the extension development path. `pnpm --filter vscode-stacktape test` exercises the bundled
language server over LSP; `pnpm package:vscode-extension` creates an installable VSIX.

For repeatable tests, prefer the [isolated API/PostgreSQL/browser fixtures](testing/console.md) when they cover the
changed behavior. The modes below apply when work needs the shared dev data plane.

Use `pnpm dev:console:ui` for UI work against the deployed dev API. Use `pnpm dev:console` for API work or an API/UI
change: it runs both locally, connects the API to the shared dev database and services, and leaves the deployed dev
Lambdas handling external webhooks and background work. The command maintains the `console-app-devlocal` support stack
and therefore needs the credentials described in `apps/console/README.md`.

`dev:console` is the complete workflow, not just the Stacktape dev subprocess. It validates the active Stacktape login
and AWS account, reads the current non-secret database and Cognito identifiers from `console-app-dev`, opens and waits
for an SSM tunnel to the shared dev database, and then starts the local API and UI. It closes the tunnel with the dev
process. The small `console-app-devlocal` support stack is refreshed only when its resolved configuration changes, so
IAM changes are applied without making ordinary warm starts redeploy.

The Console dev server includes a feedback tool for reviewing the running UI. Press the key left of 1 (`Backquote`)
outside a text field, drag a box or click an element, type a note and press Enter. The dev server writes a screenshot
and `item.json` (route, viewport, box, selector, React components with source lines) to the main checkout's ignored
`.stacktape/feedback/inbox/`; `.stacktape/feedback/README.md` there describes how agents process the inbox. The tool and
its Vite plugin exist only in `vite serve`, and `pnpm --filter @stacktape/console-ui test:bundle` proves that production
builds exclude them.

Console deployments also use the source-built workspace CLI:

```sh
pnpm deploy:console:dev # deploy console-app-dev
pnpm deploy:console     # deploy console-app-production
```

Both commands can change real AWS resources. The production command explicitly selects the `stacktape-dev` account.

To run any `stacktape`-based script from `apps/console/api/package.json` through the source-built workspace CLI, pass
its package-script name to `dev:console:cli`. The script's arguments and Console API working directory are preserved;
extra arguments are appended to the Stacktape command. Relative `--configPath`/`--cp` and working-directory overrides
are resolved from the directory where the helper was invoked. Arguments after `--` are passed to the configured script
without path rewriting.

```sh
pnpm dev:console:cli deploy:dev --ui stream
pnpm dev:console:cli deploy:dev --ui dashboard
pnpm dev:console:cli migrate:db:dev --ui stream
pnpm dev:console:cli print:spend -- --month 08/2026
```

These are real Console operations, not simulations. In particular, `deploy:dev` deploys to AWS and the production
scripts retain their production targets.

Apply committed Console migrations through the same source-built CLI and bastion path:

```sh
pnpm migrate:console:dev # shared dev database
pnpm migrate:console     # production database
```

Run the dev command first. The production command is an explicit production operation; normal Console deployments run
the migration automatically.

## Credentials and local state

Run `pnpm dev:cli login` for a human Stacktape session. Use `STACKTAPE_API_KEY` only for automation that cannot log in.
The local `package`, `synth`, and `validate` commands do not need Console authentication.

Full Console dev mode additionally requires Docker and AWS credentials for account `977946299200`. Startup fails closed
before creating the `devlocal` support stack if the active account differs. The CLI resolves the pinned SSM Session
Manager helper on first use, downloading and verifying it when it is not already cached. A separate global plugin is not
required. Inspect parameter presence without reading values with `pnpm parameters:check:console:dev` and
`pnpm parameters:check:console:devlocal`.

AWS uses the standard credential chain:

- `--profile <name>` selects a local AWS profile;
- `--awsAccount <name>` selects an account connected through Stacktape Console;
- without either, the CLI uses `AWS_PROFILE` and `AWS_DEFAULT_REGION` when present.

The development CLI still reads `apps/cli/.env.local`, but it is not the preferred credential store. Use an external
login session or short-lived environment variables. [`secrets.md`](secrets.md) defines the repository policy.

Stacktape writes project scratch data to `.stacktape/` and stack outputs to `.stacktape-stack-info/`. Both are ignored.
The full local-state ownership map lives in `apps/cli/src/config/local-state-paths.ts`.

## Local packaging and synthesis

These commands exercise the source-built CLI without the Stacktape Console. `synth` and `validate` resolve the AWS
account because account and region affect stable names. `package` loads credentials and looks up the account only when
the configuration needs them, for example for a `$Secret` or `$AwsAccountId` directive.

```sh
pnpm dev:cli package --configPath <config> --stage dev --region eu-west-1 --profile <profile>
pnpm dev:cli synth --configPath <config> --stage dev --region eu-west-1 --profile <profile>
pnpm dev:cli validate --withPackage --configPath <config> --stage dev --region eu-west-1 --profile <profile>
```

`pnpm dev:cli dev ...` runs selected workloads locally and may emulate databases or Redis in Docker. Add
`--remoteResources` only when you intentionally want a local workload to use deployed resources. Agent mode exposes a
loopback control API; `dev:stop` closes it and can clean containers left by a crashed session.

For deployment tests against a local AWS emulator, set `AWS_ENDPOINT_URL` to its loopback HTTP(S) URL and use synthetic
credentials. `AWS_ENDPOINT_URL_S3` takes precedence for CloudFormation template URLs, which use path-style bucket
addressing with an endpoint override. Without overrides, AWS template URLs keep their existing format.

Emulators without billing support can opt into `STP_SKIP_COST_DISCOVERY=1`. This skips budget and cost-tag discovery
only when the global endpoint and all configured service overrides are loopback (`localhost`, `127.0.0.0/8`, or `::1`)
and `AWS_IGNORE_CONFIGURED_ENDPOINT_URLS` is not true. Other targets reject the opt-in. Stacks that require private
CloudFormation types still discover their registry packages and registered versions.

To package helpers for a runtime without an AWS SDK, run
`pnpm --filter @stacktape/cli exec bun scripts/package-helper-lambdas.ts --dev --bundle-aws-sdk`. Normal helper and
release packaging leave SDK imports external. Rebuild with `pnpm --filter @stacktape/cli build:dev-artifacts` after
emulator testing to restore normal development artifacts.

## Read the latest main

`bun sync` puts the main checkout on the latest `origin/main`, and the Console submodule on its own latest
`origin/main`. It discards uncommitted changes and untracked files in both without asking, and keeps ignored files such
as `node_modules` and `.env.local`. It refuses to run in a linked worktree. Git then shows `apps/console` as modified
whenever the Console's `main` is newer than the pointer recorded in the public repository.

## Worktrees and Console

Let Codex or Claude Code create worktrees. Public-only tasks can leave `apps/console` uninitialized. A Console task
initializes the submodule and creates a private branch inside it:

```sh
git submodule update --init apps/console
git -C apps/console switch -c <private-feature-branch>
```

Push the private commit before committing the public pointer, then run `pnpm console:pointer:verify`. A public worktree
cannot make an unpublished private submodule commit recoverable.

On Windows, do not reuse the Windows checkout from WSL through `/mnt/c`; native dependencies will target the wrong
platform. Clone or create a separate worktree on the WSL filesystem and install there.

## Real AWS and releases

Split chunks normally use names derived from their input file sets. A shared-code edit that leaves the entries unchanged
updates only the layer configuration, without uploading function ZIPs. If Bun changes an entry too, the CLI uses content
names and prepares a temporary layer containing the old function's reachable chunks and the new chunks. It attaches that
layer before changing code, then attaches the clean new layer. Interrupted updates keep their identities pending so the
next deploy or rollback repairs them. Transition layers keep the normal 50 MB layer budget and the combined 250 MB
function-plus-layers limit, including user layers. A transition that cannot fit fails before changing a function; use
`--fullDeploy` for that release. CloudFormation itself updates configuration and code sequentially, so a full deployment
does not promise uninterrupted invocations of `$LATEST`.

`stp:artifact-digest` identifies a function package and its maps for upload reuse. `stp:code-digest` also covers its
shared layers, so the Console can distinguish source maps for releases that share the same function ZIP.

Real deployments are explicit, costed validation. Use a unique project, spell out project and stage on every command,
verify the exact account first, and delete the stack after success or failure. The guarded packaging and init canaries,
including their required environment variables and recovery behavior, live in
[`apps/cli/scripts/real-aws/README.md`](../apps/cli/scripts/real-aws/README.md). The smaller manual fixture is
[`apps/cli/_test-stacks/packaging-smoke`](../apps/cli/_test-stacks/packaging-smoke/README.md).

Preview and stable releases use the same workflow and artifact checks. See [`releasing.md`](releasing.md).
