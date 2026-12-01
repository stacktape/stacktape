# Features that act inside a customer's stack

Sleep, database auto-resize and spend protection change a customer's AWS resources while nobody runs the CLI. They share
one foundation, described here. Read this before you add or change such a feature.

The `example` feature is a complete, working feature that only tags a function. Every piece below has an example file
next to it. Copy from those.

## What a feature consists of

| Piece               | What it does                                                                                        | Where                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Definition          | Says when the feature is on, what its settings are, and what its workflow may do                    | `apps/cli/src/domain/stacktape-features/definitions.ts` |
| Settings            | The options and resource names the deploy writes for the feature, read at run time                  | one entry in the stage's settings record                |
| Check (optional)    | Runs every 5 minutes. Reads, decides, and starts a run. Never changes a resource                    | `apps/cli/helper-lambdas/stageCheck/checks/`            |
| Workflow (optional) | A Lambda durable function that makes one change and ends                                            | its own folder under `apps/cli/helper-lambdas/`         |
| State               | What the feature changed and how far it got, kept outside the runs                                  | one entry in the stage's state record                   |
| Reconciler          | Runs in the CLI before a deploy, rollback, `dev` update or delete, and brings back what was changed | `apps/cli/src/domain/stacktape-features/reconcile.ts`   |

A stack whose config uses none of these features gets nothing: no function, no rule, no record, and the same template as
before. Keep it that way. Do not put feature code into the stack's service function (`stacktapeServiceLambda`): its code
digest is in every stack's template.

## The rules

These functions run in customers' accounts and change their resources. Each rule below exists because breaking it breaks
a customer's stage.

1. **A run's input is never trusted.** Anyone with access to the stage can start a run with any JSON. The input is
   `{ "action": "...", "subjectId"?: "..." }`. The action comes from a fixed list. `subjectId` may name something the
   state record already holds (a resize proposal, a stop): the workflow looks it up there and refuses an ID it does not
   find. It is never a resource name. Which resources to act on comes from the settings record and the state record.
2. **Take the lease before changing a resource.** A deploy, rollback and delete hold the stack's lease for their whole
   run. When the lease is taken, back off and let a later tick try again.
3. **Write the state before the change.** Record the operation and what was there before. A run that dies must leave
   enough for someone else to finish or undo.
4. **Confirm right before each change.** `writer.confirm()` renews the lease and checks that no deploy ran in between.
5. **Restore only what is still yours.** Write a saved value back only if the live value is still the one you put there.
6. **A check decides, a run acts.** The stage check's role cannot change anything.
7. **Runs are short.** One transition, then the run ends. Nothing waits for hours inside a run.
8. **A role reaches only the stack's own resources.** Build every statement with `role-statements.ts`. Synthesis refuses
   any other statement.

## The records

Both live in the stack's deployment bucket.

**Settings record** (`stage-settings-<revision>.json`, type `StageSettingsRecord` in
`helper-lambdas/stage-runtime/stage-settings.ts`). Written by the deploy before CloudFormation gets the template. It
holds the stack's identity, the stage type, the alert channels, and one entry per feature that is on.

- A record is stored under its revision, a hash of its content, and never changed. The template carries the revision in
  the functions' environment (`STP_STAGE_SETTINGS_REVISION`). A rollback therefore goes back to the settings of the
  release it restores. Old records are kept for that reason; they are a few kilobytes each.
- It is plain JSON: names and ARNs built from names. It cannot hold a CloudFormation reference. For an ID that only
  CloudFormation knows, use `workflow.environment` in the definition.
- No secrets. Environment values and Describe responses never go into it.
- `stageType.positivelyNonProduction` is true only when the config, the Console or a known word in the stage's name says
  the stage is not production. A stage called `main` counts as production. Use it for everything that acts without
  asking. In the CLI the same answer comes from `stageTypeForAutomaticActions` in `@stacktape/console-api/stages`
  (`.type === 'non-production'`). Do not use `classifyStage` for this: it treats an unknown name as non-production.
  `stageType.source` says what decided: `explicit` (the config), `console`, `name` or `unknown-name`.

**State record** (`stacktape-feature-state.json`, type `StageStateRecord` in
`helper-lambdas/stage-runtime/stage-state.ts`). One per stack, created by the first deploy with a feature.

```ts
type StageStateRecord = {
  formatVersion: 1;
  generation: number; // every CLI operation adds one before it changes anything
  features: { [feature]?: FeatureState }; // yours
  alerts?: { [feature]?: { operationId; raisedAt } }; // the stage check's
};
type FeatureState = {
  phase: string; // yours: 'awake' | 'going-to-sleep' | ...
  operation?: { id; kind; startedAt; dueBy; runId? }; // the transition in flight
  before?: Record<string, unknown>; // what was there before the change
  failure?: { operationId; kind; at; message }; // the last failed operation
  data?: Record<string, unknown>; // anything else you keep
};
```

- Every write is conditional on the version that was read, so writers never overwrite each other. Writing the state
  needs no lease: a wake request can be recorded while a sleep run holds the lease.
- `failure.message` is sent to alert channels. Write plain words. Never put a payload or an AWS response in it.
- A run keeps the code version that started it. Keep the state readable by the previous version until its runs have
  ended. A reader that finds a newer `formatVersion` stops without changing anything.

## Add a feature

### 1. The definition (CLI)

`example-feature.ts` is the model. List yours in `STACKTAPE_FEATURE_DEFINITIONS`.

```ts
export const stagePowerFeature: StacktapeFeatureDefinition = {
  feature: 'stage-power',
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
  // Reads for the feature's check, beyond the two records.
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

**Role statements** (`role-statements.ts`):

| Function                          | Use it for                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------- |
| `allowOnStackResources`           | Resources that are in the stack's template. Preferred                                       |
| `allowOnResourcesTaggedWithStack` | Resources created at run time or named by AWS. Adds the `stp:stack-name` tag condition      |
| `allowReadOnly`                   | Reads that IAM cannot limit to a resource, such as metrics. The only kind the check may get |
| `allowCostMetrics`                | Writing the `Stacktape/Cost` CloudWatch metrics                                             |

The tag condition works only for actions that support `aws:ResourceTag`. Check the service's IAM reference, and prove it
on real AWS: your scenario must show that the role is refused on a resource of a second stack.

### 2. The workflow artifact

`helper-lambdas/exampleInternalWorkflow/index.ts` is the model: about 150 lines that follow every rule above.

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

The shape of a run:

```ts
export const handler = async (event: unknown, context: DurableContext) => {
  const action = (event as { action?: unknown } | null)?.action;
  if (!ACTIONS.includes(action)) return { outcome: 'refused' }; // rule 1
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
        ...createRuntimeStores({ s3, bucketName }),
        holderId,
        operation: 'stage-power sleep' // shown to a CLI command that waits for this run
      });
      await writer.update((state) =>
        withOperationStarted(state, { phase: 'going-to-sleep', operation, before: { desiredCount } })
      ); // rule 3
      await writer.close({ keepLease: true }); // the next step continues under the same lease
      return { generation: writer.generation };
    } catch (error) {
      if (isBackOffError(error)) return { busy: true }; // rule 2
      throw error;
    }
  });
  if ('busy' in begun) return { outcome: 'backed-off' };

  return context.step('change', async () => {
    const writer = await openRuntimeWriter({ ...same, expectedGeneration: begun.generation });
    try {
      await writer.confirm(); // rule 4, right before the call that changes something
      await ecs.send(new UpdateServiceCommand({ desiredCount: 0 /* ... */ }));
      await writer.update((state) => withOperationFinished(state, { phase: 'asleep' }));
      return { outcome: 'asleep' };
    } finally {
      await writer.close();
    }
  });
};
```

- `isBackOffError` is true for everything that means "stop, change nothing, a later attempt will do it": the lease is
  held or was taken over, a deploy moved the generation, or the stack has no state record (it is being deleted).
- The lease lasts two minutes without renewal. A writer renews it while its invocation runs. Across a `context.wait`,
  close with `keepLease: true`, wait at most a minute, and open a writer again with the same `holderId` and the
  `expectedGeneration` from the first step. Do not wait longer than that while you hold the lease: a deploy waits for
  you.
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

- The check runs only when its feature has a settings entry. It gets a share of the tick's 40 seconds. Pass `signal` to
  every AWS call (`client.send(command, { abortSignal: signal })`) and build clients with `clientConfig`.
- `startRun` takes a run ID, an action and at most a `subjectId` (see rule 1). The same ID starts at most one run, so
  derive it from what the run is for. A second sleep on the same night must get another ID.
- `updateState` writes your state without the lease. Use it for decisions and requests, never as a substitute for a run.
- An error in your check is caught and logged by name. The other checks still run.
- The check cannot change a resource, and its role cannot either. Do not ask for more than `allowReadOnly`.

### 4. The reconciler (CLI)

`example-reconciler.ts` is the model. List yours in `STAGE_RECONCILERS` (`reconcile.ts`). The order matters: a feature
that must see the stage awake goes after the one that wakes it.

```ts
export const stagePowerReconciler: StageReconciler = {
  feature: 'stage-power',
  reconcile: async ({ operation, removingFeature, settings, state, updateState, info }) => {
    if (state?.phase === 'awake' && !state.operation) return; // nothing to bring back
    info('Waking the stage before the deploy. This takes about two minutes.');
    await wakeAndWaitUntilHealthy(state);
    await updateState((current) => current && withOperationFinished(current, { phase: 'awake' }));
  }
};
```

- It runs before a deploy (full and fast), a rollback, a `dev` update and a delete, under the stack's lease, with the
  user's credentials. The generation has already moved, so no earlier run can interfere.
- It must wait until AWS reports the result. When it returns, CloudFormation may start.
- Throw to stop the operation. Nothing has changed at that point.
- `removingFeature` is true when the feature is gone after the operation: the stack is deleted, the new config does not
  use the feature, or a rollback restores a release from before it. Undo everything then. The feature's state is removed
  afterwards.
- Runs of an internal workflow never make a deploy or a delete ask the user. After the reconcile, the command stops the
  runs of a workflow it deletes or replaces (`endInternalWorkflowRuns`).

### 5. Your feature's own commands (CLI)

A command such as `stage wake` works on the deployed stack. It reads the state record, writes a request to it, and
starts a run. `workflow start` is refused for your workflow, so start the run yourself:

```ts
const [workflow] = findDeployedInternalWorkflows(deployedStackOverviewManager.stackInfoMap).filter(
  ({ feature }) => feature === 'stage-power'
);
const bucketName = deploymentArtifactManager.deploymentBucketName;
const state = await readStageState(stageStateStore(bucketName)); // for `stage status`
await updateFeatureState({ store: stageStateStore(bucketName), feature: 'stage-power', update: recordWakeRequest });
await awsSdkManager.durableExecutions.start({
  qualifiedFunctionArn: workflow.aliasArn,
  functionName: workflow.functionName,
  runName: `wake-${cycle}-${attempt}`,
  payload: JSON.stringify({ action: 'wake' })
});
```

`findDeployedInternalWorkflows` is in `reconcile.ts`, `stageStateStore` in `stage-records.ts`. Write the request to the
state record first: a run that is not ready for it then still finds it.

## Where the commands call the foundation

`apps/cli/src/commands/_utils/stage-features.ts` holds the three calls. All of them do nothing for a stack without a
feature.

| Command  | Reconcile                                             | Records written                     | Internal runs ended          |
| -------- | ----------------------------------------------------- | ----------------------------------- | ---------------------------- |
| deploy   | after the questions, before the `beforeDeploy` hooks  | after the upload, before the update | after the final confirmation |
| rollback | after the run confirmation, before anything is copied | none: the old record is still there | same place                   |
| `dev`    | before the dev stack update                           | before the update                   | same place                   |
| delete   | after the refusals (protection), before the hooks     | none                                | same place                   |

The order in `commands/deploy/index.ts` is fixed: reconcile, hooks, build, change plan, the price output, the resize
offer, the final confirmation, upload, records, CloudFormation. The price output and the resize offer have a marked
place there.

## What you see when something goes wrong

- The stage check logs one JSON line per tick with each check's outcome.
- A failed or stuck operation raises one alert: a failure in your state, an operation past its `dueBy`, or a run that
  failed before it wrote anything. One alert covers the whole time the problem lasts, and a second message says when it
  is gone.
- The alert goes through the stack's service function, like every alarm notification. Today it reaches the Console
  (history and incident) and the Console channels of the organization's global alarms. A stack without the Console gets
  the log line and the state record only.

## Tests

- **Rules** (when to sleep, what to stop): pure functions, table-driven.
- **Workflow and check logic against the records**: `createMemoryRecordStore` in
  `helper-lambdas/stage-runtime/memory-record-store.fixture.ts` behaves like the bucket, including the fact that code in
  the stack cannot create a record.
- **Synthesis**: `tests/synthesis-families/stacktape-features.spec.ts` shows how to assert what a feature adds, and that
  a stack without it keeps its template.
- **Real AWS**: `scripts/real-aws/stage-features-canary.ts`. It ticks the stage check directly instead of waiting five
  minutes, holds the lease from outside, stops a run half-way, and proves the role is refused on a second stack. Your
  scenario needs the same four things. Lambda deletes a durable function asynchronously, so wait a few minutes before
  you check that it is gone.

## Names

What Stacktape adds is named `stp_<feature>` (`names.ts`): the workflow's key in the stack info, the function
`<stack>-stp_stagePower`, the stage check `<stack>-stp_stageCheck`. A user's resource name is alphanumeric, so it can
never contain the underscore. CloudFormation logical IDs have no such character (`StpStagePowerFunction`), so a user
resource named `stpStagePower` is refused with a clear error, and only while the feature is on. No prefix is banned for
users.
