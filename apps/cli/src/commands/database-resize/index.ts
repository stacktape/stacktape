import type { StacktapeCliArgs } from 'src/config/cli/types';
import type { ResizeIo, ResizePlan } from '@domain-services/database-resize/types';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { checkResizeEligibility, type Eligibility } from '@domain-services/database-resize/eligibility';
import {
  dropResizeOfMissingDatabase,
  listPendingResizes,
  type PendingResize,
  planFromEntry,
  runKeptInstanceCleanup,
  runResize
} from '@domain-services/database-resize/run';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { holdStackLock } from '@domain-services/stack-operation-lock';
import { getDeployedSettingsRevision } from '@domain-services/stacktape-features/reconcile';
import { isStageMarkedProduction } from '@domain-services/stacktape-features/stage-records';
import { wakeStageBeforeDatabaseResize } from '@domain-services/stacktape-features/stage-power-reconciler';
import { classifyStage, parseStageType } from '@stacktape/console-api/stages';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { CliError, confirmationRequiredError } from '@utils/errors';
import { canAskForConfirmation, isAgentMode } from '../_utils/agent-mode';
import { initializeStackServicesForWorkingWithDeployedStack } from '../_utils/initialization';
import { sizesDifferingFromPlan } from './deploy-hook';
import { createCliResizeIo } from './io';
import {
  blockedResizeError,
  createProgressPrinter,
  describeKeptBackups,
  describePlainResize,
  describeShortPause,
  describeSizeChange
} from './output';
import { isKnownNonProductionStage, resizePlanFromConfig } from './plan';

type DatabaseResizeArgs = StacktapeCliArgs & {
  resourceName?: string;
  showStatus?: boolean;
  finish?: boolean;
  autoConfirmOperation?: boolean;
};

/** The command's result, also printed as JSON with `--agent`. */
export type DatabaseResizeResult = {
  contractVersion: 1;
  /** What the command was asked to do. */
  action: 'status' | 'resize' | 'finish';
  databases: {
    resourceName: string;
    /**
     * `resized`: the database has the size from the config now. `unchanged`: it already had it. `not-possible`: the
     * short pause cannot be used; `reason` says why. `deleted`: the kept previous instance was deleted. `kept`: it
     * stays until `deleteAfter`. `in-progress` and `watching` are what `--status` reports. `dropped`: `--finish` removed
     * the record of a started resize whose database no longer exists in AWS.
     */
    outcome:
      | 'dropped'
      | 'resized'
      | 'unchanged'
      | 'not-possible'
      | 'deleted'
      | 'kept'
      | 'in-progress'
      | 'watching'
      | 'nothing-pending';
    message: string;
    reason?: string;
    reasonCode?: string;
    sizeChange?: string;
    keptInstances?: string[];
    deleteAfter?: string;
    /** The facts the eligibility check read, for a program that decides what to do next. */
    facts?: Eligibility['facts'];
    pending?: PendingResize;
  }[];
};

const describeUtc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * Whether the stage is known not to be production, so the command may act without asking. The stage's production mark
 * outweighs everything else: a failed promotion leaves it while the restored config, the Console and the name may still
 * say non-production, and sleep, spend protection and automatic resizing then treat the stage as production too.
 */
const knownNonProduction = async ({
  stage,
  projectName,
  bucketName
}: {
  stage: string;
  projectName: string;
  bucketName: string;
}) => {
  if (await isStageMarkedProduction(bucketName)) return false;
  const project = globalStateManager.projects?.find(({ name }) => name === projectName);
  const stored = {
    explicitStageType:
      parseStageType(project?.deployedStageTypes?.[stage]) ??
      parseStageType(configManager.config?.stackConfig?.stageType),
    consoleStageType: parseStageType(project?.consoleStageTypes?.[stage])
  };
  // Also reads as production when the classifier and the name disagree about a name that says nothing.
  return classifyStage({ stageName: stage, ...stored }).isProduction
    ? false
    : isKnownNonProductionStage({ stageName: stage, ...stored });
};

const confirm = async ({ message, autoConfirm }: { message: string; autoConfirm: boolean }) => {
  if (autoConfirm) return;
  if (!canAskForConfirmation()) throw confirmationRequiredError({ message, hints: 'Pass --yes to confirm.' });
  if (!(await tuiManager.promptConfirm({ message, defaultValue: false }))) {
    throw new CliError({ category: 'INPUT', code: 'DATABASE_RESIZE_CANCELLED', message: 'Nothing was changed.' });
  }
};

const print = (result: DatabaseResizeResult, text: () => string[]) => {
  if (isAgentMode()) return;
  for (const line of text()) tuiManager.info(line);
};

const describePending = (pending: PendingResize) => {
  if (pending.phase === 'in-progress') {
    return `${pending.resourceName}: a resize to ${[...new Set(Object.values(pending.targets))].join(', ')} was started at ${describeUtc(pending.startedAt)} and is not finished${pending.lastStep ? ` (last step asked for: ${pending.lastStep})` : ''}. Run the command without --status to continue it.`;
  }
  return `${pending.resourceName}: resized. The previous instance ${pending.keptInstances.join(', ')} is kept until ${describeUtc(pending.deleteAfter!)}${pending.cleanupDue ? ', which has passed' : ''} and bills until it is deleted (--finish).`;
};

/**
 * `stacktape database resize`: moves a deployed database to the size in the config with a pause of seconds, or continues
 * a resize that a deploy or an earlier run left unfinished. `--status` shows what is in progress and which previous
 * instance is kept; `--finish` deletes the kept previous instance.
 */
export const commandDatabaseResize = async (): Promise<DatabaseResizeResult> => {
  const early = globalStateManager.args as DatabaseResizeArgs;
  const action: DatabaseResizeResult['action'] = early.showStatus ? 'status' : early.finish ? 'finish' : 'resize';
  const { args, stackContext } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: action !== 'status',
    commandRequiresConfig: action === 'resize',
    projectMustExist: true
  });
  const { resourceName, autoConfirmOperation } = args as DatabaseResizeArgs;
  const bucketName = awsResourceNames.deploymentBucket(globalStateManager.targetStack.globallyUniqueStackHash);

  if (action === 'status') {
    // Showing the status deletes nothing, so it takes no operation lock.
    const io = createCliResizeIo({
      bucketName,
      confirmLock: async () => {
        throw new Error('Showing the resize status holds no operation lock.');
      }
    });
    const pending = listPendingResizes(await io.record.read(), io.now()).filter(
      (entry) => !resourceName || entry.resourceName === resourceName
    );
    const result: DatabaseResizeResult = {
      contractVersion: 1,
      action,
      databases: pending.map((entry) => ({
        resourceName: entry.resourceName,
        outcome: entry.phase,
        message: describePending(entry),
        ...(entry.keptInstances.length ? { keptInstances: entry.keptInstances, deleteAfter: entry.deleteAfter } : {}),
        pending: entry
      }))
    };
    print(result, () =>
      pending.length
        ? pending.map(describePending)
        : ['No database resize is in progress, and no previous instance is kept.']
    );
    return result;
  }

  // The same lock a deploy takes: a resize and a deploy never change the stack at the same time.
  const lock = await holdStackLock({ bucketName, operation: 'database resize' });
  const io = createCliResizeIo({ bucketName, confirmLock: lock.confirm });
  const result: DatabaseResizeResult = { contractVersion: 1, action, databases: [] };
  // A sleeping stage's databases are stopped, and a resize refuses a stopped database: the stage wakes first, the way
  // a deploy wakes it.
  const wakeStage = () =>
    wakeStageBeforeDatabaseResize({
      bucketName,
      settingsRevision: getDeployedSettingsRevision(deployedStackOverviewManager.stackInfoMap),
      stackName: globalStateManager.targetStack.stackName,
      info: (message) => tuiManager.info(message)
    });

  if (action === 'finish') {
    const production = !(await knownNonProduction({
      stage: stackContext.stage,
      projectName: stackContext.projectName,
      bucketName
    }));
    // A resize that stopped before its end is continued to the sizes it was started for, which the record holds.
    const unfinished = Object.entries((await io.record.read())?.databases ?? {}).filter(
      ([name, entry]) => entry.phase === 'in-progress' && (!resourceName || name === resourceName)
    );
    // Deleting a kept previous instance needs no running database; continuing a resize does.
    if (unfinished.length) await wakeStage();
    for (const [name, entry] of unfinished) {
      // A database deleted outside Stacktape cannot be finished, and its record would block every operation.
      if (await dropResizeOfMissingDatabase({ resourceName: name, io })) {
        const message = `Database ${name} no longer exists in AWS, so the record of its unfinished resize was removed.`;
        result.databases.push({ resourceName: name, outcome: 'dropped', message });
        if (!isAgentMode()) tuiManager.warn(message);
        continue;
      }
      const plan = planFromEntry(name, entry);
      if (!plan) {
        throw new CliError({
          category: 'STACK',
          code: 'DATABASE_RESIZE_RECORD_INCOMPLETE',
          message: `The record of the resize of database ${name} does not say which instances it changes, so it cannot be continued.`,
          hints: ['Check the database in the AWS console, then run the resize again with the config at hand.']
        });
      }
      tuiManager.info(
        `Continuing the resize of database ${name} to ${[...new Set(Object.values(entry.targets))].join(', ')}, started at ${describeUtc(entry.startedAt)}.`
      );
      if (production) {
        await confirm({
          message: `Continue the resize of ${name} on ${stackContext.stage} now? Writes pause for a few seconds.`,
          autoConfirm: !!autoConfirmOperation
        });
      }
      const outcome = await runResize({ plan, io, onProgress: createProgressPrinter(name) });
      if (outcome.status === 'blocked') throw blockedResizeError(name, outcome, { inDeploy: false });
      result.databases.push({ resourceName: name, outcome: 'resized', message: outcome.message });
      if (!isAgentMode()) tuiManager.success(outcome.message);
    }
    const pending = listPendingResizes(await io.record.read(), io.now()).filter(
      (entry) => entry.phase === 'watching' && (!resourceName || entry.resourceName === resourceName)
    );
    for (const entry of pending) {
      if (!entry.cleanupDue) {
        await confirm({
          message: `Delete ${entry.keptInstances.join(', ')} now, before ${describeUtc(entry.deleteAfter!)}? It is the instance ${entry.resourceName} ran on before its resize. Its automated backups are kept.`,
          autoConfirm: !!autoConfirmOperation
        });
      }
      const outcome = await runKeptInstanceCleanup({
        resourceName: entry.resourceName,
        io,
        evenIfEarly: true,
        onProgress: createProgressPrinter(entry.resourceName)
      });
      if (outcome.status === 'blocked') throw blockedResizeError(entry.resourceName, outcome, { inDeploy: false });
      const message =
        outcome.status === 'done'
          ? `${outcome.message} ${describeKeptBackups(await io.record.read(), entry.resourceName)}`
          : outcome.message;
      result.databases.push({
        resourceName: entry.resourceName,
        outcome: outcome.status === 'done' ? 'deleted' : 'kept',
        message,
        keptInstances: entry.keptInstances
      });
      if (!isAgentMode()) tuiManager.success(message);
    }
    if (!pending.length && !unfinished.length) {
      const message = 'No database resize is unfinished, and no previous database instance is kept.';
      result.databases.push({ resourceName: resourceName ?? '', outcome: 'nothing-pending', message });
      if (!isAgentMode()) tuiManager.info(message);
    }
    await lock.release();
    return result;
  }

  const databases = configManager.databases.filter(({ name }) => !resourceName || name === resourceName);
  if (resourceName && !databases.length) {
    throw new CliError({
      category: 'NON_EXISTING_RESOURCE',
      code: 'DATABASE_NOT_IN_CONFIG',
      message: `The config has no relational database named "${resourceName}".`,
      hints: configManager.databases.length
        ? `Relational databases in the config: ${configManager.databases.map(({ name }) => name).join(', ')}.`
        : 'The config has no relational databases.'
    });
  }

  if (databases.length) await wakeStage();
  type Candidate = { plan: ResizePlan; eligibility: Eligibility; resuming: boolean };
  const candidates: Candidate[] = [];
  for (const database of databases) {
    // Overrides and a final transform can give the template another size than the config: a deploy resizes such a
    // database, from the template it builds.
    if ((database as { overrides?: unknown }).overrides || configManager.finalTransform) {
      throw new CliError({
        category: 'CONFIG',
        code: 'DATABASE_RESIZE_NEEDS_DEPLOY',
        message: `The size database ${database.name} gets can differ from its config: the config has ${configManager.finalTransform ? 'a final transform' : 'overrides for it'}. This command reads the config only, so it does not resize it.`,
        hints: [
          `Resize it with ${tuiManager.prettyCommand('deploy')}, which reads the size from the template it builds. ${tuiManager.prettyCommand('database:resize --finish')} continues a resize that is already started.`
        ]
      });
    }
    const plan = resizePlanFromConfig({ database, stackResources: stackManager.existingStackResources });
    if (!plan) {
      result.databases.push({
        resourceName: database.name,
        outcome: 'not-possible',
        reasonCode: 'not-deployed',
        reason: 'It is not deployed yet.',
        message: `${database.name} is not deployed yet. Deploy it first.`
      });
      continue;
    }
    const entry = (await io.record.read())?.databases[database.name];
    const resuming = entry?.phase === 'in-progress';
    const eligibility = await checkResizeEligibility({ plan, io });
    candidates.push({ plan, eligibility, resuming });
  }

  for (const { plan, eligibility, resuming } of candidates) {
    const name = plan.resourceName;
    const facts = eligibility.facts;
    const sizeChange = facts ? describeSizeChange(facts.classes, facts.targets) : '';
    // A resize in progress is continued whatever a fresh check would say: the check describes a database at rest.
    if (!resuming && eligibility.eligible === false) {
      const unchanged = eligibility.code === 'already-at-target';
      const message = unchanged
        ? `${name}: ${eligibility.reason}`
        : `${name} cannot be resized with a short pause: ${eligibility.reason} ${describePlainResize(plan.kind).replace('AWS restarts it', 'A deploy resizes it the plain way: AWS restarts it')}`;
      result.databases.push({
        resourceName: name,
        outcome: unchanged ? 'unchanged' : 'not-possible',
        message,
        ...(unchanged ? {} : { reason: eligibility.reason, reasonCode: eligibility.code }),
        ...(facts ? { facts } : {})
      });
      if (!isAgentMode()) tuiManager.info(message);
      continue;
    }

    tuiManager.info(
      resuming
        ? `Continuing the resize of database ${name}.`
        : `Database ${name} changes size (${sizeChange}). ${eligibility.eligible ? describeShortPause(eligibility) : ''}`
    );
    if (!(await knownNonProduction({ stage: stackContext.stage, projectName: stackContext.projectName, bucketName }))) {
      await confirm({
        message: `${resuming ? 'Continue the resize of' : 'Resize'} ${name} on ${stackContext.stage} now? Writes pause for a few seconds.`,
        autoConfirm: !!autoConfirmOperation
      });
    }
    const outcome = await runResize({ plan, io: io as ResizeIo, onProgress: createProgressPrinter(name) });
    if (outcome.status === 'blocked') throw blockedResizeError(name, outcome, { inDeploy: false });
    // A resize started for other sizes (the config changed meanwhile) ends on those sizes.
    const differing = await sizesDifferingFromPlan(plan, io);
    if (differing.length) {
      throw new CliError({
        category: 'STACK',
        code: 'DATABASE_RESIZE_SIZE_DIFFERS',
        message: `The resize of database ${name} finished, but on other sizes than the config has: ${differing.join('; ')}.`,
        hints: [`Run ${tuiManager.prettyCommand('database:resize')} again to move it to the sizes in the config.`]
      });
    }
    const pending = listPendingResizes(await io.record.read(), io.now()).find((entry) => entry.resourceName === name);
    const kept = pending?.keptInstances.length
      ? { keptInstances: pending.keptInstances, deleteAfter: pending.deleteAfter }
      : {};
    const nextSteps = [
      `The stack's template still names the old size. The next ${tuiManager.prettyCommand('deploy')} records the new one without touching the database.`,
      ...(kept.keptInstances
        ? [
            `The previous instance keeps billing until it is deleted: by this command with --finish, or by the first deploy after ${describeUtc(kept.deleteAfter!)}.`
          ]
        : [])
    ];
    result.databases.push({
      resourceName: name,
      outcome: 'resized',
      message: [outcome.message, ...nextSteps].join(' '),
      ...(sizeChange ? { sizeChange } : {}),
      ...kept,
      ...(facts ? { facts } : {})
    });
    if (!isAgentMode()) {
      tuiManager.success(outcome.message);
      for (const line of nextSteps) tuiManager.info(line);
    }
  }
  if (!databases.length && !isAgentMode()) tuiManager.info('The config has no relational databases.');
  await lock.release();
  return result;
};
