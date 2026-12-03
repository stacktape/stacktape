# Features that act inside a customer's stack

Sleep, database auto-resize and spend protection change a customer's AWS resources while nobody runs the CLI. They share
one foundation, described here. Read this before you add or change such a feature.

The `example` feature is a complete, working feature that only tags a function. Every piece below has an example file
next to it. Copy from those.

## What a feature consists of

| Piece               | What it does                                                                                 | Where                                                   |
| ------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Definition          | Says when the feature is on, what its settings are, and what its workflow may do             | `apps/cli/src/domain/stacktape-features/definitions.ts` |
| Settings            | The options and resource names the deploy writes for the feature, read at run time           | one entry in the stage's settings record                |
| Check (optional)    | Runs every 5 minutes. Reads, decides, and starts a run. Never changes a resource             | `apps/cli/helper-lambdas/stageCheck/checks/`            |
| Workflow (optional) | A Lambda durable function that makes one change and ends                                     | its own folder under `apps/cli/helper-lambdas/`         |
| State               | What the feature changed and how far it got, kept outside the runs                           | one entry in the stage's state record                   |
| Reconciler          | Runs in the CLI before every operation on the stack and brings back what the feature changed | `apps/cli/src/domain/stacktape-features/reconcile.ts`   |

A stack gets all of this only when its config uses a feature. A stack without one gets no new resource, no extra AWS
call, and the same template byte for byte. A `dev` session never has a feature.

## The rules

These functions run in customers' accounts and change their resources. Each rule below exists because breaking it breaks
a customer's stage.

1. **A run's input is never trusted.** Anyone with access to the stage can start a run with any JSON. The input is
   `{ "action", "subjectId"?, "authorizedBy"? }`. The action comes from a fixed list. `subjectId` may name something the
   state record already holds (a resize proposal, a stop): the workflow looks it up there and refuses an ID it does not
   find. It is never a resource name. `authorizedBy.generation` can only make a run stop. Which resources to act on
   comes from the settings record and the state record.
2. **Take the lease before changing a resource.** A deploy, rollback and delete hold the stack's lease for their whole
   run. When the lease is taken, back off and let a later tick try again.
3. **Act only for the stack you decided on.** The check starts a run for one generation of the stack. A run that gets
   the lease after a deploy does nothing.
4. **Finish what was left before you start.** A writer that finds an operation in flight from a run that died finishes
   or undoes it first.
5. **Write the state before the change.** Record the operation and what was there before. A run that dies must leave
   enough for someone else to finish or undo.
6. **Change a resource only with `writer.mutate()`.** It renews the lease, checks everything again, gives the call 15
   seconds and tells you what became of it. When the outcome is `unknown`, stop: AWS may still apply the call.
7. **Restore only what is still yours.** Write a saved value back only if the live value is still the one you put there.
8. **A check decides, a run acts.** The stage check's role cannot change anything.
9. **Runs are short.** One transition, then the run ends. Nothing waits for hours inside a run.
10. **A role reaches only the stack's own resources.** Build every statement with `role-statements.ts`. Synthesis
    refuses any other statement. No statement takes a name pattern: `app-prod*` also matches `app-prod-eu`.

## The lease and the state record: what a writer does and what it may assume

A "writer" is code inside the stack that changes a resource: a step of an internal workflow. `openRuntimeWriter`
(`helper-lambdas/stage-runtime/runtime-writer.ts`) does the checking. This section says what it guarantees, so you know
what your code must still do.

**Who can hold the lease.** One holder at a time: a CLI operation (deploy, rollback, `cf:rollback`, delete, a `dev`
update) or one run of one internal workflow. The lease is the object `stack-operation-lock.json` in the deployment
bucket. Taking, renewing and giving it back are conditional writes, so two holders cannot both succeed.

### The six rules of the lease

They rest on time margins, not on knowing what each AWS service does with a request.

| Time                                                          | Value                       | Constant                           |
| ------------------------------------------------------------- | --------------------------- | ---------------------------------- |
| Lease                                                         | 120 s from the last renewal | `STACK_LOCK_LEASE_MS`              |
| Guard                                                         | 30 s                        | `STACK_LOCK_RUNTIME_GUARD_MS`      |
| Longest a call that changes a resource may take, with retries | 15 s, half the guard        | `RUNTIME_CALL_TIMEOUT_MS`          |
| Longest one run holds the lease in one go                     | 15 minutes                  | `STACK_LOCK_RUNTIME_MAX_TENURE_MS` |

1. **A change is started only while more than the guard time is left of the lease, and has 15 seconds.**
   `writer.mutate()` renews the lease and counts 90 seconds (lease less guard) from the moment it sent the renewal, on a
   clock that only goes forward. If its own checks took so long that nothing is left, it throws `LeaseEndingError` and
   the call is not made. The call then gets 15 seconds in all, the client's retries included. At that moment the writer
   aborts the signal it passed to the call, which cancels what the client still has queued, and stops waiting, also for
   a client that ignores the signal. The limit is the writer's because a client's timeout is none: the AWS SDK only logs
   a warning when `requestTimeout` passes, and each retry starts a new request.
2. **Nobody takes over a run's lease early.** A CLI operation, and another run, wait until the lease is given back, or
   until it has ended **and the guard time has passed** (150 seconds after the last renewal). So a call that was started
   under the old lease has landed, or never will, before the next holder looks at the resource. This only holds when the
   lease is left to end. A writer therefore never gives its lease back after a call without a clear answer (see "When a
   call gets no clear answer" below). A lease that a CLI operation left behind is taken over after 120 seconds, as
   before, and only by a CLI operation.
3. **A lease that has ended is dead.** `resume` works only on a lease that is still live, and only once for each
   `tenure`: the writer that continues has a new `tenure`. A run whose lease has ended starts over: it opens a writer
   without `resume`, which takes the lease again (after the guard time), reads the state again and checks the generation
   again. What the run itself left is handed to it as `interrupted`, like anybody else's.
4. **A run cannot hold the lease for ever.** 15 minutes after it took it, renewing and continuing stop working, however
   often it renewed. A run that needs longer gives the lease back and takes it again, which lets a waiting deploy in.
5. **Time comes from S3.** Whether a lease has ended is decided from the two times S3 sends with the lock: when it was
   last written, and when it was read. Never from the clock of a laptop or a function. If S3's answer has no time, the
   lease counts as live: nothing is taken over and nothing is continued.
6. **A claim of the state record checks the lease as well as the generation.** Every holder of the lease has a number
   that is higher than the one before it (`fence`). A writer claims the record with its number, and the record refuses a
   claim with a lower number than the last one. So a writer that took the lease, stalled, and wakes up after its
   successor claimed the record cannot push the successor out. After the claim, every write names the writer's tenure,
   and the record refuses the writes of every writer but the last.

**What happens when a holder dies.**

| The holder was                                     | Then                                                                                                                                                                                                                                                                        |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A run that crashed, timed out or was stopped       | 150 seconds after its last renewal another run, or a CLI operation, takes the lease over. It is told what the dead run left: `writer.interrupted`                                                                                                                           |
| A CLI operation that was killed                    | Only the next CLI operation takes the lease over, 120 seconds after the last renewal. It repairs what the killed one left half-done. No run acts on the stack until then, however long that takes. The stage check reports it once, on its first tick after the lease ended |
| A CLI operation that ended with Ctrl+C or an error | It gave the lease back. A run may take it, but acts only once CloudFormation is at rest (see below)                                                                                                                                                                         |

### When a call gets no clear answer

A call that timed out, lost its connection or got an error of AWS's own may still be applied by AWS, seconds later.
Reading the resource right after it proves nothing: it can show the old value now and the new one in a moment. A run
that read the old value, recorded "nothing happened" and gave the lease back would let a deploy in before the request
lands. So the writer decides, not the feature. `mutate()` returns one of three outcomes:

| `outcome`   | When                                                                                                                                                     | The writer                                            | You                                      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------- |
| `succeeded` | AWS answered that it applied the call. `value` is what your call returned                                                                                | Goes on                                               | Record the result                        |
| `refused`   | AWS answered the only attempt with an error of the 4xx kind: no permission, not found, not valid, throttled. `code` is the error's name                  | Goes on. `close()` gives the lease back as usual      | Record the failure, or do something else |
| `unknown`   | The 15 seconds ran out, the connection failed, AWS reported an error of its own (5xx), the client failed after a retry, or your call threw anything else | Stops for good, and lets its lease end (see the list) | Return from the step. Record nothing     |

After `unknown`:

- The writer refuses `mutate()`, `confirm()` and `update()` with `ChangeOutcomeUnknownError`, for which `isBackOffError`
  is true. You cannot record "finished" or "failed" for an operation whose outcome nobody knows.
- `close()` does not give the lease back, and does not keep it for a later step either: a `resume` of that tenure fails.
  The lease ends by itself, so the next holder, a run or a CLI operation, gets it 150 seconds after the writer's last
  renewal. By then AWS has applied the request or dropped it.
- The feature's state gets `unknownOutcome: { description, at }`, and the operation stays recorded as in flight. The
  next writer finds both in `writer.interrupted`, and a CLI reconciler in its `state`. Whoever finds the mark reads the
  resource first and decides from what is there. `withOperationFinished` and `withOperationFailed` remove the mark.
- The stage check reports the operation as stuck after its `dueBy`, like any other operation that was left in flight.

One more case is treated with the same care. When the client needed more than one attempt before AWS answered, the
earlier attempt may still land. A success after a retry is a success, and the writer goes on, but `close()` lets the
lease end instead of giving it back. A refusal after a retry counts as `unknown`. The writer reads the number of
attempts from what your call returns or throws (`$metadata.attempts`), so return the client's answer as it is.

### The steps of a writer

In this order, every time:

1. **Open.**
   `openRuntimeWriter({ ...createRuntimeStores({ s3, bucketName }), feature, holderId, operation, expectedGeneration })`.
   Pass the generation from the run's input (`authorizedGenerationOf(event)`). Opening takes the lease, checks four
   things, and claims the state record (rule 6). If any of it fails it gives the lease back and throws an error for
   which `isBackOffError` is true: stop, change nothing, let a later attempt do it.
   - The generation is the expected one. If not: a deploy, rollback or delete ran since the check decided.
   - The settings revision this function was deployed with is the one named in the state record. If not: this code
     belongs to a release that is being replaced or was rolled back.
   - CloudFormation is at rest: `CREATE_COMPLETE`, `UPDATE_COMPLETE`, `UPDATE_ROLLBACK_COMPLETE` (or the two import
     statuses). If not: something is updating or rolling back the stack, or left it failed.
   - The state record exists and can be read.
2. **Recover.** If `writer.interrupted` is set, a run before you recorded an operation and did not record its end. Its
   `before` says what was there before it changed anything. Finish or undo it now, and record that
   (`withOperationFinished` or `withOperationFailed`). `withOperationStarted` throws `OperationInFlightError` while
   another operation is recorded, so you cannot skip this. If `writer.interrupted.unknownOutcome` is set, one of that
   run's calls got no clear answer: read the resource before you finish or undo anything.
3. **Record.** `writer.update((state) => withOperationStarted(state, { phase, operation, before }))`. Read `before` from
   the live resources now, under the lease. Give the operation an ID that is the same when the step runs again (derive
   it from the run's ARN): recording the same operation twice keeps the first `before`.
4. **Change with `mutate`.** Every call that changes a resource goes through
   `await writer.mutate('set the size of the web service to 0', (signal) => ecs.send(command, { abortSignal: signal }))`:
   one request per `mutate`, the signal passed on, the client's answer returned as it is. The description is plain words
   without a payload or a secret: it is written to the state record when the outcome is unknown. The client needs no
   timeout or retry settings for this (rule 1).
5. **When the outcome is `unknown`:** return from the step. Do not read the resource to decide, and do not record
   success or failure: the writer would refuse it. The next writer does that, after the lease has ended.
6. **Record the result.** `withOperationFinished` or `withOperationFailed`. Compute what you write from `before`, not
   from a counter you increment: writing the same result twice must give the same state.
7. **Close.** `writer.close()` gives the lease back. To continue in a later invocation of the same run (after a
   `context.wait`), close with `{ keepLease: true }`, return `writer.tenure` from the step, and open the next writer
   with `resume: tenure` (rule 3). Wait at most a minute in between. Always close, in a `finally`: after an `unknown`
   outcome `close()` knows not to give the lease back.

**A retry after an S3 timeout.** You do not handle this; the library does, and here is what it does. A write can be
applied although its answer is lost. The SDK then sends it again with the old `If-Match` and S3 answers "precondition
failed", which looks like another writer.

- A state write has an ID, and the record keeps the IDs of its last 32 writes. A write that finds its own ID in the
  record is done, whoever wrote after it, and is not applied a second time.
- A lease write has a body that is unique to its holder and moment. After "precondition failed", and also after a
  request that threw, the lock is read back: if it holds that body, the write succeeded. If a request threw and the
  write is not there, you get the error, and the lease is still yours to renew.

**When a writer finds a newer generation.** It stops. `StaleGenerationError` is a back-off error. It does not restore
anything and does not write anything: the CLI operation that moved the generation has already brought back what this
feature changed, or is doing so now. The run ends with what it has; the next tick decides again.

**What you may assume inside the call of `mutate()`**, for its 15 seconds: you hold the lease; no CLI operation started
since you opened; CloudFormation was at rest a moment ago; the release in effect is yours; nobody else's writer claimed
the record. **What you may not assume:** that a resource is as you last saw it (read it under the lease), that the
previous writer finished (check `interrupted`), that another feature has nothing in flight on a resource you both change
(`writer.record().features` shows every feature's `operation`), or that nobody outside Stacktape starts a CloudFormation
update between the check and your call.

**Two features on one resource.** Restoring a resource another feature has changed since can undo that feature's work.
Spend protection's undo of a task cap on a service that sleep stopped is the case today: it writes the count into
sleep's `before` (`SleepingServices` in `spendStop/levers.ts`, through `writer.updateOther` in a run and
`updateOtherState` in a reconciler) instead of starting tasks, and the wake brings it back.

**`confirm()` and `signal()`** are still there for code from before `mutate()`. `confirm()` does the checks, and
`signal()` aborts 90 seconds after them. A writer whose signal fired lets its lease end. That is all this way protects
against: it does not notice a call that failed without a clear answer for another reason. Do not use it in new code.

**The stage check writes without the lease** (`updateState`). It may write what it decided or was asked: `phase`,
`data`. It may not change `operation` or `before`. The dispatcher compares them with a copy it took before your code
ran, so changing them in place is caught too.

## The records

All live in the stack's deployment bucket. Code in the stack can replace them and can never create them: its role may
write only with `If-Match`.

**Settings record** (`stage-settings-<revision>.json`, type `StageSettingsRecord` in
`helper-lambdas/stage-runtime/stage-settings.ts`). Written by the deploy before CloudFormation gets the template. It
holds the stack's identity, the stage type, the alert channels, and one entry per feature that is on.

- A record is stored under its revision, a hash of its content, and never changed. The template carries the revision in
  the functions' environment (`STP_STAGE_SETTINGS_REVISION`). A rollback therefore goes back to the settings of the
  release it restores. Old records are kept for that reason; they are a few kilobytes each.
- Every read recomputes the hash. A record whose content was changed under its name is refused.
- It is plain JSON: names and ARNs built from names. It cannot hold a CloudFormation reference. For an ID that only
  CloudFormation knows, use `workflow.environment` in the definition.
- A feature stores only the top-level fields it lists in `settingsFields`. No secrets: a field whose name says
  "password", "secret", "token", "credential" or "key" is refused, and so is an unresolved directive.
- `stageType.positivelyNonProduction` is true only when the config, the Console or a known word in the stage's name says
  the stage is not production. A stage called `main` counts as production. Use it for everything that acts without
  asking. In the CLI the same answer comes from `stageTypeForAutomaticActions` in `@stacktape/console-api/stages`
  (`.type === 'non-production'`). Do not use `classifyStage` for this: it treats an unknown name as non-production.
  `stageType.source` says what decided: `explicit` (the config), `console`, `name` or `unknown-name`.
- A rollback restores the settings of an older release, and with them its stage type. The state record's `production`
  mark outweighs them: read the stage type through `isPositivelyNonProduction` or `withStageTypeInEffect`
  (`stage-state.ts`). The stage check context and the CLI reconcile already hand you settings made by
  `withStageTypeInEffect`; a workflow reads `writer.record()`.

**State record** (`stacktape-feature-state.json`, type `StageStateRecord` in
`helper-lambdas/stage-runtime/stage-state.ts`). One per stack, created by the first deploy with a feature.

```ts
type StageStateRecord = {
  formatVersion: 1;
  generation: number; // every CLI operation adds one before it changes anything
  settingsRevision?: string; // the release in effect; the CLI sets it under the lease
  writer?: { tenureId; holderId; feature }; // the writer that opened the record last
  features: { [feature]?: FeatureState }; // yours
  alerts?: { [feature]?: { operationId; raisedAt; reason } }; // the stage check's
  production?: { since; why }; // the stage is production, whatever restored settings say
};
type FeatureState = {
  phase: string; // yours: 'awake' | 'going-to-sleep' | ...
  operation?: { id; kind; startedAt; dueBy; runId? }; // the transition in flight
  before?: Record<string, unknown>; // what was there before the change
  failure?: { operationId; kind; at; message }; // the last failed operation
  unknownOutcome?: { description; at }; // the writer's: a call got no clear answer, read the resource first
  data?: Record<string, unknown>; // anything else you keep
};
```

- Treat `generation` as a name, not as a count. A new record starts at a random place and adds one per CLI operation, so
  a record that is created again or restored never has a generation that an old run remembers. Pass it around as it is
  (`authorizedGenerationOf(event)`, `writer.generation`) and only compare it for equality.
- `production` is the CLI's, written under the lease. A deploy that worked writes what its config says: the mark for
  production, no mark for a stage that is positively not production. A failed deploy that rolled back,
  `stacktape rollback` and `cf:rollback` only add it, when the stage counts as production now. Only a deploy removes it.
- `finishedAt` is set by `withOperationFinished`. The stage check uses it as proof that something worked again.
- `failure.message` is sent to alert channels. Write plain words. Never put a payload or an AWS response in it.
- A run keeps the code version that started it. Keep the state readable by the previous version until its runs have
  ended. A reader that finds a newer `formatVersion` stops without changing anything.

**The copy** (`stacktape-feature-state.backup.json`). Every write of the state record is followed by a write of this
copy. The record counts its writes, and the copy is replaced only by a record with a higher count, so a write of the
copy that arrives late cannot undo a later one. When the record is missing or unreadable, the CLI restores it from the
copy, at a generation that was never used. When both are lost, the CLI stops every operation on the stack and says how
to go on: look at the stage by hand, then run the command with `STP_STAGE_FORCE=<stack name>`. Your reconciler then gets
`stateWasReset: true` and no state.

## Every way a stack can change, and what brings the stage back first

"Reconcile" below means: the CLI takes the lease, adds one to the generation, names the deployed release as the one in
effect, and runs every feature's reconciler. It stops the command, before anything changed, when a reconciler fails or
does not return in its time (20 minutes unless it says otherwise), unless the reconciler says a failure only warns
(`onFailure`).

**The override.** `STP_STAGE_FORCE=<stack name>` turns every stop of the foundation into a warning, for an urgent fix: a
feature this version does not know (`STAGE_FEATURE_NEEDS_NEWER_STACKTAPE`), a lost state record (`STAGE_STATE_LOST`,
then the CLI starts from an empty one), unreadable settings (`STAGE_SETTINGS_UNREADABLE`), a reconciler that failed or
ran out of time (`STAGE_RECONCILE_FAILED`, `STAGE_RECONCILE_TIMED_OUT`), and runs that could not be stopped
(`STAGE_RUNS_NOT_STOPPED`). Every one of these errors names the variable and says what going on risks, and so does the
warning. It applies only to the stack it names. It never goes past another operation: a lost lease or a generation that
moved under the command (`StackLockLostError`, `StaleGenerationError`) still stops it. Checks outside the reconcile,
such as `refuseOverUnfinishedResize`, do not read it.

| Path                                                                      | Reconcile                                                                          | What else protects the stage                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy`, full                                                            | Yes, before the hooks                                                              | The lease for the whole command. The new release is named in the state record before CloudFormation gets the template                                                                                                                                                        |
| `deploy`, fast (code only)                                                | Yes, the same call. The command does not know yet that the deploy will be fast     | The lease for the whole command. The release does not change                                                                                                                                                                                                                 |
| `deploy function`                                                         | Does not exist in this CLI. A code-only change is a fast `deploy`                  |                                                                                                                                                                                                                                                                              |
| `rollback` (to an earlier release)                                        | Yes, with the features of the release it restores                                  | The restored release is named before the update. A release from before a feature: every feature undoes what it changed                                                                                                                                                       |
| CloudFormation's own rollback after a failed deploy, CLI still running    | The deploy reconciled before it started                                            | The CLI holds the lease until the rollback ends, then names the old release again                                                                                                                                                                                            |
| The same, CLI interrupted (Ctrl+C) or failed while CloudFormation goes on | The deploy reconciled before it started                                            | The lease is given back, but no writer acts while the stack's status is `…_IN_PROGRESS` or `…_FAILED`. Afterwards the state record still names the new release, so the old release's functions do nothing until the next deploy                                              |
| The same, CLI killed                                                      | The deploy reconciled before it started                                            | The lease stays with the killed command. No run takes it over. The next CLI operation does, and reconciles                                                                                                                                                                   |
| `cf:rollback` (continue a failed rollback)                                | Yes, before it calls CloudFormation                                                | It takes the lease, and names the release CloudFormation left deployed afterwards                                                                                                                                                                                            |
| `dev` update of a stack that has a feature                                | Yes. The update removes the feature                                                | The lease is held for the update only, not for the session                                                                                                                                                                                                                   |
| `delete`                                                                  | Yes, after the refusals (deletion protection)                                      | Before the bucket is emptied, the delete leaves a marker and then removes the state record and its copy, so a function that still runs cannot write them again. A delete that stops after that can be run again: the marker tells it that the stage was already brought back |
| The release command of a deploy                                           | It runs inside `deploy`, after the reconcile. There is no separate command         | The deploy's lease                                                                                                                                                                                                                                                           |
| A deploy the Console starts                                               | It runs the CLI on a runner: the same as `deploy`, with the version the runner has | See "Older versions"                                                                                                                                                                                                                                                         |
| A change made in the CloudFormation console or with another tool          | No                                                                                 | No writer acts while the stack's status is not at rest. Nothing brings the stage back first: this is outside what Stacktape can see                                                                                                                                          |

**Older versions.** Three cases, from the newest to the oldest version:

| Who runs the command                                                                                  | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A version that has this foundation, but not a feature the stack uses (the feature shipped later)      | The reconcile stops the command before it changes anything: `STAGE_FEATURE_NEEDS_NEWER_STACKTAPE`. It names the feature and says to use the version that deployed the stage. The state is untouched                                                                                                                                                                                                                                                    |
| A version with the stack lock, from before this foundation                                            | Its first write is the stack lock. While the stack has a feature, the bucket's policy refuses a write of the lock, the state record or its copy that does not carry the marker every newer version sends (`stp-stage-protocol/1` in the user agent). The command fails with S3's "access denied … explicit deny in a resource-based policy" before it reaches CloudFormation. The statement's ID says why: `StacktapeStageFeaturesNeedANewerStacktape` |
| A version from before the stack lock (3.x), or `cf:rollback` of a version from before this foundation | Not stopped by this: neither writes one of the gated objects before it calls CloudFormation. Accepted, with two reasons. A 3.x CLI refuses a config that contains the new options, so it takes a different config, deployed with an old CLI, onto a stage that is asleep. And the Console refuses such an operation for a stage with a feature                                                                                                         |

**The minimum version.** A stage with one of these features needs, for every deploy, rollback and delete, the first
Stacktape version that contains this foundation or a newer one. Each feature's documentation names that version. An
older version fails with S3's "access denied" on `stack-operation-lock.json`. The Console should refuse the operation
before it starts, for a stage whose stack info has an entry with `outputs.stacktapeFeature`, and where it sees that
"access denied" it should say what it means: this stage needs a newer Stacktape.

The statement is added by the first deploy with a feature and removed by the deploy that removes the last one, and by a
delete. It is a guard against old software, not against people: anyone can set a user agent.

## Add a feature

### 1. The definition (CLI)

`example-feature.ts` is the model. List yours in `STACKTAPE_FEATURE_DEFINITIONS`.

```ts
export const stagePowerFeature: StacktapeFeatureDefinition = {
  feature: 'stage-power',
  // The top-level fields `settings` may return. Anything else stops the deploy.
  settingsFields: ['awakeHours', 'services'],
  // Returns the feature's settings entry when the config uses the feature, `undefined` when it does not.
  settings: ({ config, stack }) => {
    const sleep = config.stackConfig?.sleep;
    if (!sleep) return undefined;
    return { awakeHours: sleep.awakeHours, services: config.allContainerWorkloads.map(/* names */) };
  },
  workflow: {
    memory: 256,
    timeout: 60,
    runTimeout: 1800,
    iamRoleStatements: ({ config }) => [
      allowOnStackResources({
        actions: ['ecs:UpdateService'],
        resources: services.map(({ name }) => stackResource.ref(cfLogicalNames.ecsService(name, false)))
      })
    ]
  },
  // Reads for the feature's check, beyond the records.
  checkIamRoleStatements: () => [allowReadOnly({ actions: ['cloudwatch:GetMetricData'] })]
};
```

Also add your feature's line to three small tables, so messages name it correctly: `FEATURE_OPTION_NAMES`
(`stack-additions.ts`), `FEATURE_TITLES` (`helper-lambdas/stageCheck/failure-alerts.ts`) and `STACKTAPE_WORKFLOW_HINTS`
(`src/domain/durable-workflows/run-rules.ts`, where you name your feature's commands).

What you get for free once the definition is listed: the settings entry, the workflow function with `DurableConfig`, the
version publisher and the `stp-live` alias, the stage check with its rule, the stack info entry with
`outputs.stacktapeFeature`, artifact upload, a clear refusal in `me-south-1`, no alarms on the workflow, and the refusal
of `workflow start|stop|resume|rerun|approve|reject`.

**Role statements** (`role-statements.ts`). A workflow's role must not reach a resource of another stack in the same
account, also when that stack's name starts with this one's (`app-prod` and `app-prod-eu`).

| Function                          | Use it for                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| `allowOnStackResources`           | Resources that are in the stack's template, by their exact ARN. Preferred                  |
| `allowOnResourcesTaggedWithStack` | Resources whose ARN the template cannot name. Adds the `stp:stack-name` tag condition      |
| `allowUnscopedActions`            | Actions that AWS cannot limit to a resource at all. The workflow checks the target in code |
| `allowReadOnly`                   | Reads on every resource, such as metrics. With `allowCostMetrics`, all the check may get   |
| `allowCostMetrics`                | Writing the `Stacktape/Cost` CloudWatch metrics                                            |

- **Name a resource** with `stackResource.arnAttribute(logicalId)`, `stackResource.ref(logicalId)` or
  `stackResource.arnFromTemplate('arn:…:db:${LogicalId}')`. All three give the exact ARN. `arnFromTemplate` refuses `*`
  and `?`. An object you build yourself with the same shape is refused.
- **Tagging actions** (`TagResource`, `UntagResource`, `AddTagsToResource`, …) go in a statement of their own. It gets a
  condition that keeps the role away from the `stp:` and `aws:` tags, which say whose a resource is.
- **A tag condition** is accepted only for the actions in `TAG_CONDITION_ACTIONS`, and never for a tagging action. An
  action that ignores `aws:ResourceTag` would be allowed on every resource the pattern matches, in every stack. To add
  an action: check that its resource type lists `aws:ResourceTag/${TagKey}` in the AWS Service Authorization Reference,
  add it to the list, and show both halves in your real-AWS scenario: allowed on your own resource, refused on the same
  kind of resource of a stack whose name starts with yours.
- **A read** is accepted only from `READ_ONLY_ACTIONS`. Add yours there if its response holds state, sizes, counts or
  metrics. Never add one that returns a secret, a credential, a signed URL or environment values
  (`lambda:GetFunctionConfiguration`, `ecs:DescribeTaskDefinition`, `ssm:GetParameter`, …). A read on every resource
  also returns other stacks' data, so one that carries data, like `events:ListTargetsByRule` (the input and headers a
  rule sends), is not on the list either: grant it on your stack's own rule with `allowOnStackResources`.
- **When AWS has no resource-level permission for an action** (the "Resource types" column of the action is empty in the
  Service Authorization Reference), IAM can only allow it on every resource of the account. First look for another API
  that does take a resource. If there is none: add the action to `ACTIONS_WITHOUT_RESOURCE_LEVEL_PERMISSIONS` with a
  comment that says so, grant it with `allowUnscopedActions`, write the identifiers of the stack's own resources to your
  settings entry at deploy time, and call `assertOwnedResource(settings.thoseIds, target)`
  (`helper-lambdas/stage-runtime/owned-resources.ts`) right before every call. It compares whole identifiers. Never take
  the target from a list or describe call: those return other stacks' resources too.

Two optional parts of a definition, both used by spend protection:

- `templateOverride(context, template)` changes the finished template when the feature is on, for example to put the
  stack's tag on resources CloudFormation does not tag, so `allowOnResourcesTaggedWithStack` can reach them. Never
  change a property that replaces a resource.
- `deployNotice({ settings, context, template })` returns one line the deploy prints before the stack update, for
  example what the feature itself costs, or what a sleep stops and when. A feature that changes what runs, or when, says
  so here: without the line, nothing in the deploy's output shows that the config turned it on.

### 2. The workflow artifact

`helper-lambdas/exampleInternalWorkflow/index.ts` is the model: about 200 lines that follow every rule above.

1. Create `apps/cli/helper-lambdas/<yourWorkflow>/index.ts` with `export default withDurableExecution(handler)`.
2. The artifact is named like the function it becomes: `stp_` plus the feature in camel case, for example
   `stp_stagePower` (`internalWorkflowResourceName`). Register that name in `HELPER_LAMBDA_NAMES` and `HELPER_LAMBDAS`
   (`src/config/random.ts`), in `scripts/package-helper-lambdas.ts` (where it points to your folder) and in
   `scripts/verify-helper-lambda-artifacts.ts`. The typed fixtures that list every helper will fail to compile until you
   add the name there too. No user resource can have such a name, so the artifact never shares a prefix in the
   deployment bucket with a user's function.
3. In `package-helper-lambdas.ts` set `bundleAwsSdk: true` and `outputModuleFormat: 'esm'`. Both are required. The
   durable SDK records every step through `@aws-sdk/client-lambda`, and the copy in the Lambda runtime can be older than
   the pinned one. The SDK also reads `import.meta`, which is a syntax error in a CommonJS file: a workflow bundled as
   CommonJS fails before its first line runs.
4. Put what the CLI also needs (types, constants) in a separate `contract.ts`. The CLI must not load the workflow's
   code.

The shape of a run. The steps are the ones in "The lease and the state record" above.

```ts
export const handler = async (event: unknown, context: DurableContext) => {
  const action = (event as { action?: unknown } | null)?.action;
  if (!ACTIONS.includes(action)) return { outcome: 'refused' }; // rule 1
  const authorizedGeneration = authorizedGenerationOf(event); // rule 3: what the check decided on
  if (action === 'sleep' && authorizedGeneration === undefined) return { outcome: 'refused' }; // only the check decides a sleep
  const holderId = context.executionContext.durableExecutionArn; // names this run's lease

  const settings = await context.step('read-settings', () =>
    readStageSettings({ s3, bucketName: env.STP_DEPLOYMENT_BUCKET, revision: env.STP_STAGE_SETTINGS_REVISION })
  );
  const mine = settings?.features['stage-power'];
  if (!mine) return { outcome: 'feature-off' };

  const begun = await context.step('begin', async () => {
    try {
      const writer = await openRuntimeWriter({
        feature: 'stage-power',
        ...createRuntimeStores({ s3, bucketName }), // the lease, the records, the release, the stack's status
        holderId,
        operation: 'stage-power sleep', // shown to a CLI command that waits for this run
        expectedGeneration: authorizedGeneration
      });
      try {
        if (writer.interrupted) await finishOrUndo(writer, writer.interrupted); // rule 4
        const before = await readLiveValues(mine); // under the lease
        await writer.update((state) => withOperationStarted(state, { phase: 'going-to-sleep', operation, before })); // rule 5
      } catch (error) {
        await writer.close();
        throw error;
      }
      await writer.close({ keepLease: true }); // the next step continues this lease
      return { generation: writer.generation, tenure: writer.tenure };
    } catch (error) {
      if (isBackOffError(error)) return { busy: true }; // rule 2
      throw error;
    }
  });
  if ('busy' in begun) return { outcome: 'backed-off' };

  return context.step('change', async () => {
    try {
      const writer = await openRuntimeWriter({ ...same, expectedGeneration: begun.generation, resume: begun.tenure });
      try {
        // Rule 6. The writer checks the lease right before the call, gives it 15 seconds and says what became of it.
        const change = await writer.mutate('set the size of the web service to 0', (signal) =>
          ecs.send(new UpdateServiceCommand({ desiredCount: 0 /* ... */ }), { abortSignal: signal })
        );
        // AWS may still apply the call. Record nothing: the next run reads the service first.
        if (change.outcome === 'unknown') return { outcome: 'unknown' };
        if (change.outcome === 'refused') {
          await writer.update((state) => withOperationFailed(state, { phase: 'awake', at, message: change.code }));
          return { outcome: 'failed' };
        }
        await writer.update((state) => withOperationFinished(state, { phase: 'asleep' }));
        return { outcome: 'asleep' };
      } finally {
        await writer.close();
      }
    } catch (error) {
      if (isBackOffError(error)) return { outcome: 'superseded' }; // a deploy or another run took over
      throw error;
    }
  });
};
```

- `isBackOffError` is true for everything that means "stop, change nothing, a later attempt will do it": the lease is
  held or was taken over, a deploy moved the generation, the stack runs another release, CloudFormation is changing the
  stack, or the stack has no state record (it is being deleted).
- On a failure, write `withOperationFailed(state, { phase, message, at })` and return. The stage check reports it.
- Code outside `context.step` runs again on every replay. Put every AWS call in a step.

### 3. The check

`helper-lambdas/stageCheck/checks/example.ts` is the model. List yours in `STAGE_CHECKS` (`registry.ts`), in the order
the checks should run.

```ts
export const powerCheck: StageCheck = {
  feature: 'stage-power',
  name: 'power',
  run: async ({ time, settings, featureSettings, state, signal, clientConfig, startRun, updateState, log }) => {
    if (!settings.stageType.positivelyNonProduction) return; // disarmed by a deploy that says production
    const shouldSleep = decide(featureSettings, state, time); // a pure function: test it with a table
    if (!shouldSleep || state?.phase === 'asleep') return;
    await startRun({ runId: `sleep-${cycle}-${attempt}`, action: 'sleep' });
  }
};
```

- The check runs only when its feature has a settings entry. A tick has 50 seconds from the moment the function is
  invoked. 12 of them are kept for reporting problems; the checks share the rest. Pass `signal` to every AWS call
  (`client.send(command, { abortSignal: signal })`) and build clients with `clientConfig`.
- Once a check's time is up, its `startRun` and `updateState` throw, also if its code is still running.
- `startRun` takes a run ID, an action and at most a `subjectId` (see rule 1). The run is started for the generation the
  tick read. The same ID starts at most one run, so derive it from what the run is for. A second sleep on the same night
  must get another ID.
- `updateState` writes your state without the lease. Use it for decisions and requests (`phase`, `data`), never as a
  substitute for a run. It refuses a change of `operation` or `before`.
- `reportAlert(alert)` reports a feature's own alert to the Console, the same path as the foundation's failure alerts.
  It is `undefined` for a stack not connected to the Console. Give each alert a stable `sourceEventId`: the Console
  ignores the same ID a second time.
- An error in your check is caught and logged by name. The other checks still run.
- The check cannot change a resource, and its role cannot either. Do not ask for more than `allowReadOnly`.
- `time` is the moment the tick began, by the function's own clock. Decide by it. The time in the event that started the
  tick is not used for anything but dropping a delivery that is late or early.
- A tick is dropped when it is more than four minutes late, more than a minute early, for another stack or release, and
  while a deploy, rollback or delete holds the stack's lock. `startRun` looks at the lock once more right before it
  starts a run.
- A stage whose lock was left behind (a killed command), or whose function runs another release than the one named, is
  paused: nothing acts until someone runs a CLI command that takes the lock. The tick still runs, with `paused` in its
  result, but only the checks that have `whilePaused`, and instead of `run`. Its context has no `startRun`. It may read,
  write its own `phase` and `data`, and report its own alerts: spend protection keeps reading spending and alerting.
  Return what the pause is about to cost in plain words, such as queued messages a sleeping stage would wake for; the
  dispatcher sends it to the alert channels once per pause, with the command that ends the pause. A check that writes
  requests or attempts before it starts a run (sleep) must keep that out of `whilePaused`. A run never takes over a lock
  a CLI command left: that lock marks work only the CLI can finish (a half-done code swap).

### 4. The reconciler (CLI)

`example-reconciler.ts` is the model. List yours in `STAGE_RECONCILERS` (`reconcile.ts`). The order matters: a feature
that must see the stage awake goes after the one that wakes it.

```ts
export const stagePowerReconciler: StageReconciler = {
  feature: 'stage-power',
  title: 'sleep', // the feature's name in messages
  timeoutMs: 25 * 60_000, // default: 20 minutes
  onFailure: { action: 'stop', leftBehind: 'Part of the stage may still be asleep: …' },
  reconcile: async ({ operation, removingFeature, settings, state, stateWasReset, updateState, info, signal }) => {
    if (state?.phase === 'awake' && !state.operation) return; // nothing to bring back
    info('Waking the stage before the deploy. This takes about two minutes.');
    for (const service of servicesStillAsleep(state)) {
      await wake(service, { abortSignal: signal });
      await updateState((current) => markAwake(current, service)); // each finished step is written
    }
    await updateState((current) => current && withOperationFinished(current, { phase: 'awake' }));
  }
};
```

- It runs before every operation in the table above, under the stack's lease, with the user's credentials. The
  generation has already moved, so no earlier run can interfere.
- A feature that is deployed must have a reconciler, also when it has nothing to bring back. Without one, every command
  on a stack with the feature stops (`STAGE_FEATURE_NEEDS_NEWER_STACKTAPE`).
- It must wait until AWS reports the result. When it returns, CloudFormation may start.
- It has a time limit. Pass `signal` to every AWS call and waiter. When the time is up, the command stops and gives the
  lease back, and `updateState` throws. Write each finished step to the state as you go, so the next command continues
  instead of starting over.
- Throw when you cannot bring the stage back. `onFailure` says what the command does then:
  - `stop`: it stops before the stack changes. Use it when the operation breaks on what is left (CloudFormation fails on
    a stopped database).
  - `warn`: it warns and goes on. Use it only when the operation does not break on what is left and your feature
    finishes it by itself afterwards (`finishedBy`), as spend protection's stage check ends a stop the deploy could not
    restore. A failure warns only after you called `canFinishLater()`: call it once the state says what is left and the
    release after the operation can finish it (`settingsAfterOperation`), so a failure to write that state still stops
    the command. When that release cannot (spend protection with `stop: never`, or a resource it no longer stops the
    same way, has no right to restore it), call `cannotFinishLater(reason)` instead: the error then says why. A delete,
    or an operation that removes the feature, still stops: nothing would finish the work afterwards.
  - `leftBehind` says in plain words what a failure leaves as it is. The warning quotes it, and the error quotes it as
    what `STP_STAGE_FORCE` risks.
- `removingFeature` is true when the feature is gone after the operation: the stack is deleted, the new config does not
  use the feature, or a rollback restores a release from before it. Undo everything then. The feature's state is removed
  afterwards.
- `stateWasReset` is true after the user started from an empty record. `state` is `undefined` then, although the feature
  may have changed resources. Bring back what you can see on the resources themselves.
- `state.unknownOutcome` is set when a run's call got no clear answer. The command waited for that run's lease to end,
  so AWS has applied the call or dropped it. Read the resource and decide from what is there, as you do for any
  operation that was left in flight.
- Runs of an internal workflow never make a deploy or a delete ask the user. After the reconcile, the command stops the
  runs of a workflow it deletes or replaces, and goes on only when none is left (`endInternalWorkflowRuns`).

### 5. Your feature's own commands (CLI)

A command such as `stage wake` works on the deployed stack. It reads the state record, writes a request to it, and
starts a run. `workflow start` is refused for your workflow, so start the run yourself:

```ts
const [workflow] = findDeployedInternalWorkflows(deployedStackOverviewManager.stackInfoMap).filter(
  ({ feature }) => feature === 'stage-power'
);
const bucketName = deploymentArtifactManager.deploymentBucketName;
const state = await readStageState(stageStateStore(bucketName)); // for `stage status`
await updateFeatureState({
  store: stageStateStore(bucketName),
  backupStore: stageStateBackupStore(bucketName),
  feature: 'stage-power',
  update: recordWakeRequest
});
await awsSdkManager.durableExecutions.start({
  qualifiedFunctionArn: workflow.aliasArn,
  functionName: workflow.functionName,
  runName: `wake-${cycle}-${attempt}`,
  payload: JSON.stringify({ action: 'wake' })
});
```

`findDeployedInternalWorkflows` is in `reconcile.ts`, the two stores in `stage-records.ts`. Write the request to the
state record first: a run that is not ready for it then still finds it. A run started by a person carries no
`authorizedBy`. Decide per action whether the workflow accepts that: a wake that a person asked for, yes; a sleep or a
stop that only the check may decide, no.

## Where the commands call the foundation

`apps/cli/src/commands/_utils/stage-features.ts` holds the calls. All of them do nothing for a stack without a feature.

| Command       | `reconcileStageBeforeOperation`                       | `nameStageReleaseBeforeUpdate`      | `settleStageAfterUpdate`                                            |
| ------------- | ----------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------- |
| deploy        | after the questions, before the `beforeDeploy` hooks  | after the upload, before the update | after the update, and after a rollback                              |
| rollback      | after the run confirmation, before anything is copied | before the update                   | the same                                                            |
| `cf:rollback` | before the rollback                                   | none                                | `settleStageAfterCloudFormationRollback`                            |
| `dev`         | before the dev stack update                           | before the update                   | the same, then the lease is released                                |
| delete        | after the refusals (protection), before the hooks     | none                                | `removeStageRecordsBeforeStackDelete`, before the bucket is emptied |

`endInternalWorkflowRuns` runs right after the reconcile in every command that can remove a workflow.

The order in `commands/deploy/index.ts` is fixed: reconcile, hooks, build, change plan, the price output, the resize
offer, the final confirmation, upload, records, CloudFormation. The price output and the resize offer have a marked
place there.

## What you see when something goes wrong

- The stage check logs one JSON line per tick with each check's outcome and the runs it started, whether the stage was
  paused, or the reason it dropped the tick.
- A failed or stuck operation raises one alert: a failure in your state, an operation past its `dueBy`, or a run that
  failed before it wrote anything. One alert covers the whole time the problem lasts, and a second message says when it
  is gone.
- An alert is written to the state record before it is sent, and sent again on every tick until the Console has it. A
  problem that could not be reported is not forgotten.
- An alert for a failed run is closed only after an operation finished (`finishedAt` is later than the alert). A run
  that ended without an error is no proof: a run that backed off ends that way too.
- **A stage in which nothing acts is reported as well.** After a deploy that was killed, and after a deploy that died
  while CloudFormation rolled back, no run changes anything until the next deploy, rollback or delete. The check reads
  the stack's lock (it never writes it) and reports this once: on its first tick after the killed operation's lease
  ended, or when another release than the deployed one has been named for half an hour with no operation at work.
  Stacktape repairs nothing by itself here. Spend alerts still go out while the stage is paused.
- The check reports to the Stacktape Console itself, with its own AWS identity. It reaches the Console's history, an
  incident, and the Console channels of the organization's global alarms. A stack without the Console gets the log line
  and the state record only.
- The check cannot invoke the stack's service function. That function does many privileged things and chooses which from
  its event.
- Nothing retries a failed operation by itself. Your check sees `state.failure` on the next tick and decides.

## Tests

- **Rules** (when to sleep, what to stop): pure functions, table-driven.
- **Workflow and check logic against the records**: `createMemoryRecordStore` in
  `helper-lambdas/stage-runtime/memory-record-store.fixture.ts` behaves like the bucket, including the fact that code in
  the stack cannot create a record. `runtime-writer.test.ts` shows how to set up a stack, a dead holder, a deploy in
  between, a lost answer, and a call that times out and is applied later (`setTimer` holds the 15 seconds).
- **Synthesis**: `tests/synthesis-families/stacktape-features.spec.ts` shows how to assert what a feature adds, and that
  a stack without it keeps its template.
- **Real AWS**: `scripts/real-aws/stage-features-canary.ts`. It ticks the stage check directly instead of waiting five
  minutes, holds the lease from outside, stops a run half-way, and proves the role is refused on a function of a stack
  whose name starts with its own, once for each kind of role statement. Your scenario needs the same things. Lambda
  deletes a durable function asynchronously, so wait a few minutes before you check that it is gone.

## Names

What Stacktape adds is named `stp_<feature>` (`names.ts`): the workflow's key in the stack info, the function
`<stack>-stp_stagePower`, the stage check `<stack>-stp_stageCheck`. A user's resource name is alphanumeric, so it can
never contain the underscore. CloudFormation logical IDs have no such character (`StpStagePowerFunction`), so a user
resource named `stpStagePower` is refused with a clear error, and only while the feature is on. No prefix is banned for
users.

## The first real feature: stage sleep

`stackConfig.sleep` is built on all of the above. Read it next to the example when yours needs more than the example
shows.

| Piece                                                                       | Where                                                |
| --------------------------------------------------------------------------- | ---------------------------------------------------- |
| Definition, settings, validation, role                                      | `stage-power-feature.ts`                             |
| Schedule and precedence, as pure functions                                  | `helper-lambdas/stagePower/schedule.ts`, `decide.ts` |
| The steps that stop and start resources, shared by the workflow and the CLI | `helper-lambdas/stagePower/transition.ts`, `aws.ts`  |
| Workflow                                                                    | `helper-lambdas/stagePower/index.ts`                 |
| Check                                                                       | `helper-lambdas/stageCheck/checks/power.ts`          |
| Reconciler                                                                  | `stage-power-reconciler.ts`                          |
| Commands                                                                    | `src/commands/stage/`                                |
| Real AWS                                                                    | `scripts/real-aws/stage-sleep-canary.ts`             |

What it adds to the patterns above:

- **Steps that anyone can continue.** `advanceSleep` and `advanceWake` make as much progress as AWS allows and return.
  The workflow calls them in rounds with a wait in between. Each round takes the lease and gives it back: a database
  takes minutes to stop, nothing needs the lease while a run only waits for it, and a deploy that arrives gets in
  between two rounds instead of waiting. The reconciler calls them in a loop with the user's credentials, because it
  holds the lease and a run would wait for it. Both read the real state of every resource first, so a run that died is
  continued by the next caller, with the `before` that run saved.
- **A call without a clear answer ends the run.** Every change goes through `mutate`, with clients that send one request
  and never retry. On `unknown` the round throws `OutcomeUnknownError`, and the run ends without reading, changing or
  recording anything more. The next run needs no special path for the `unknownOutcome` mark: every round already reads
  each resource before it changes one. Before a round opens a writer it reads the state record, and opens none when the
  record carries this run's own mark: the lock would hand a run its own lease back at once. The reconciler makes the
  same changes with `mutateDirectly`, because the command holds the lease throughout.
- **A request before a run.** The check and the CLI write the request to the state record, then start a run with the
  request's ID as `subjectId` and the generation they decided on. A run whose request was replaced ends without touching
  anything. A run without a `subjectId` (the Console's button) records the request itself.
- **Resources found in the stack, not predicted.** The settings name logical IDs. The workflow asks CloudFormation for
  the stack's resources and acts on the ones it finds. Use this when the config cannot tell whether a resource exists.
- **A lost state record.** With `stateWasReset`, the reconciler rebuilds what it can from the resources
  (`beforeFromLiveState`): what is stopped is started.
