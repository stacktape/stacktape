import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { ResizeIo, ResizePlan } from '@domain-services/database-resize/types';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { checkResizeEligibility } from '@domain-services/database-resize/eligibility';
import {
  listPendingResizes,
  removeResizeLeftoversBeforeStackDelete,
  runKeptInstanceCleanup,
  runResize
} from '@domain-services/database-resize/run';
import { holdStackLock } from '@domain-services/stack-operation-lock';
import { parseStageType } from '@stacktape/console-api/stages';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { canAskForConfirmation } from '../_utils/agent-mode';
import { createCliResizeIo } from './io';
import {
  blockedResizeError,
  createProgressPrinter,
  describePlainResize,
  describeShortPause,
  describeSizeChange
} from './output';
import {
  chooseResizeMode,
  type DatabaseResizeFlag,
  describeDatabaseTemplateChange,
  isKnownNonProductionStage,
  resizePlanFromConfig
} from './plan';

/** What a deploy did about one database's size, for the command result (`--agent`, MCP). */
export type DatabaseResizeReport = {
  resourceName: string;
  /** `short-pause`: resized before CloudFormation. `plain`: CloudFormation restarts it. `none`: nothing to resize. */
  mode: 'short-pause' | 'plain' | 'none';
  sizeChange?: string;
  /** Why the short pause was not used, or what the resize ended with. */
  detail?: string;
  /** Previous instances that stay for the watch window, and when they may be deleted. */
  keptInstances?: string[];
  deleteAfter?: string;
};

type DeployArgs = { databaseResize?: DatabaseResizeFlag; autoConfirmOperation?: boolean };

const flagName = () => tuiManager.prettyOption('databaseResize');

const describeUtc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

const knownNonProduction = () =>
  isKnownNonProductionStage({
    stageName: globalStateManager.targetStack.stage,
    explicitStageType: parseStageType(configManager.stackConfig?.stageType),
    consoleStageType: parseStageType(configManager.consoleStageType)
  });

const runToEnd = async ({ plan, io }: { plan: ResizePlan; io: ResizeIo }) => {
  const outcome = await runResize({ plan, io, onProgress: createProgressPrinter(plan.resourceName) });
  if (outcome.status === 'blocked') throw blockedResizeError(plan.resourceName, outcome, { inDeploy: true });
  return outcome;
};

const keptOf = async (io: ResizeIo, resourceName: string) => {
  const pending = listPendingResizes(await io.record.read(), io.now()).find(
    (entry) => entry.resourceName === resourceName
  );
  return pending?.keptInstances.length
    ? { keptInstances: pending.keptInstances, deleteAfter: pending.deleteAfter }
    : {};
};

/** What a deploy decided about its databases' sizes, and the work that follows from it. */
export type DatabaseResizePlan = {
  /**
   * Does what was decided: finishes an unfinished resize, deletes previous instances whose watch window has passed, and
   * resizes with a short pause. Returns what happened to each database, for the command result.
   */
  run: () => Promise<DatabaseResizeReport[]>;
};

/**
 * The questions and decisions of a deploy about its databases' sizes. It runs in a deploy that goes through
 * CloudFormation, before the deploy's final confirmation, and changes nothing: `run` on the result does the work, after
 * that confirmation and before anything is uploaded or applied.
 *
 * For each database whose size the deploy changes, it says what a plain resize costs in downtime and, when the database
 * can take it, offers the resize with a short pause. An accepted resize runs to its end in `run`, so the CloudFormation
 * update that follows finds the size in place. A resize that an earlier command left unfinished is finished first:
 * CloudFormation must not change a database in the middle of one. `run` also deletes previous instances whose watch
 * window has passed; the ones still kept are named here.
 */
export const planDatabaseResizes = async ({
  oldTemplate,
  newTemplate,
  bucketName,
  rollsBackOnFailure
}: {
  oldTemplate: CloudFormationTemplate | undefined;
  newTemplate: CloudFormationTemplate;
  bucketName: string;
  /** CloudFormation undoes this deploy when it fails, which would also return a resized database to its old size. */
  rollsBackOnFailure: boolean;
}): Promise<DatabaseResizePlan> => {
  const databases = configManager.databases;
  if (!databases.length || stackManager.stackActionType !== 'update') return { run: async () => [] };
  // The deploy of an existing stack holds the stack's lock since it started; this shares it.
  const lock = await holdStackLock({ bucketName, operation: 'deploy' });
  const io = createCliResizeIo({ bucketName, confirmLock: lock.confirm });
  const args = globalStateManager.args as DeployArgs;
  const stage = globalStateManager.targetStack.stage;
  const reports: DatabaseResizeReport[] = [];
  /** What `run` does, in order. Nothing in it has started when this function returns. */
  const work: (() => Promise<void>)[] = [];

  for (const database of databases) {
    const { name } = database;
    const plan = resizePlanFromConfig({ database, stackResources: stackManager.existingStackResources });
    if (!plan) continue;
    const change = describeDatabaseTemplateChange({ databaseName: name, oldTemplate, newTemplate });
    let entry = (await io.record.read())?.databases[name];
    if (!change.changesSize && !entry) continue;

    if (entry?.phase === 'in-progress') {
      const startedAt = describeUtc(entry.startedAt);
      if (args.databaseResize !== 'short-pause') {
        const explanation = `A resize of database ${name} with a short pause was started at ${startedAt} and is not finished. CloudFormation must not change the database in the middle of it.`;
        if (!canAskForConfirmation()) {
          throw new CliError({
            category: 'STACK',
            code: 'DATABASE_RESIZE_UNFINISHED',
            message: explanation,
            hints: [
              `Pass ${flagName()} short-pause to finish it in this deploy, or run ${tuiManager.prettyCommand('database:resize')} first.`,
              `To undo it instead, set ${name} back to its previous size in the config and do the same.`
            ]
          });
        }
        tuiManager.warn(explanation);
        const proceed = await tuiManager.promptConfirm({
          message: `Finish the resize of ${name} now? Writes pause for a few seconds at each switch.`,
          defaultValue: false
        });
        if (!proceed) {
          throw new CliError({
            category: 'STACK',
            code: 'DATABASE_RESIZE_UNFINISHED',
            message: `The deploy stopped: the resize of database ${name} is not finished.`,
            hints: [`Run ${tuiManager.prettyCommand('database:resize')} to finish it, then deploy again.`]
          });
        }
      }
      work.push(async () => {
        tuiManager.info(`Continuing the resize of database ${name} that was started at ${startedAt}.`);
        const outcome = await runToEnd({ plan, io });
        tuiManager.success(outcome.message);
        reports.push({ resourceName: name, mode: 'short-pause', detail: outcome.message, ...(await keptOf(io, name)) });
      });
      continue;
    }

    if (entry?.phase === 'watching') {
      const pending = listPendingResizes(await io.record.read(), io.now()).find(
        ({ resourceName }) => resourceName === name
      );
      if (pending?.cleanupDue) {
        work.push(async () => {
          tuiManager.info(
            `Database ${name}: the instance from before its last resize (${pending.keptInstances.join(', ')}) was kept until ${describeUtc(pending.deleteAfter!)}. Deleting it now; its automated backups stay.`
          );
          const cleanup = await runKeptInstanceCleanup({
            resourceName: name,
            io,
            onProgress: createProgressPrinter(name)
          });
          if (cleanup.status === 'blocked') {
            tuiManager.warn(
              `The previous instance of ${name} was not deleted: ${cleanup.reason} ${cleanup.whatToDo.join(' ')}`
            );
          }
        });
        // It is gone by the time a resize of this deploy starts.
        entry = undefined;
      } else if (pending) {
        tuiManager.info(
          `Database ${name}: the instance from before its last resize (${pending.keptInstances.join(', ')}) is kept until ${describeUtc(pending.deleteAfter!)} and bills until it is deleted. ${tuiManager.prettyCommand('database:resize --finish')} deletes it earlier.`
        );
      }
      if (!change.changesSize) continue;
    }

    const eligibility = await checkResizeEligibility({ plan, io });
    const facts = eligibility.facts;
    const sizeChange = facts ? describeSizeChange(facts.classes, facts.targets) : '';
    if (eligibility.eligible === false && eligibility.code === 'already-at-target') {
      // The size is already in place, for example from a resize this deploy's earlier attempt finished.
      reports.push({ resourceName: name, mode: 'none', detail: eligibility.reason });
      continue;
    }
    const plain = (reason: string, hint?: string): DatabaseResizeReport => {
      tuiManager.info(
        [
          `Database ${name} changes size${sizeChange ? ` (${sizeChange})` : ''}. ${describePlainResize(plan.kind)}`,
          reason,
          hint
        ]
          .filter(Boolean)
          .join(' ')
      );
      return { resourceName: name, mode: 'plain', ...(sizeChange ? { sizeChange } : {}), detail: reason };
    };

    if (eligibility.eligible === false) {
      reports.push(
        eligibility.code === 'writer-not-resized'
          ? plain(eligibility.reason)
          : plain(`A resize with a short pause is not possible here: ${eligibility.reason}`)
      );
      continue;
    }
    if (entry?.kept) {
      reports.push(
        plain(
          `A resize with a short pause is not possible now: the instance from before the last resize is still kept until ${describeUtc(entry.kept.deleteAfter)}.`,
          `Delete it first with ${tuiManager.prettyCommand('database:resize --finish')} to use the short pause again.`
        )
      );
      continue;
    }
    if (change.otherChanges.length) {
      reports.push(
        plain(
          `A resize with a short pause is not offered because this deploy changes more of the database than its size (${change.otherChanges.slice(0, 4).join(', ')}${change.otherChanges.length > 4 ? ', …' : ''}).`,
          'Deploy the size change on its own to use the short pause.'
        )
      );
      continue;
    }

    const rollbackNote = rollsBackOnFailure
      ? ' If this deploy fails afterwards, CloudFormation rolls back and returns the database to its previous size the plain way.'
      : '';
    const mode = chooseResizeMode({
      flag: args.databaseResize,
      canAsk: canAskForConfirmation(),
      autoConfirm: !!args.autoConfirmOperation,
      knownNonProduction: knownNonProduction()
    });
    let shortPause = mode === 'short-pause';
    if (mode === 'ask') {
      tuiManager.info(
        [
          `Database ${name} changes size (${sizeChange}).`,
          `  Plain: ${describePlainResize(plan.kind)}`,
          `  Short pause: ${describeShortPause(eligibility)}${rollbackNote}`
        ].join('\n')
      );
      shortPause = await tuiManager.promptConfirm({
        message: `Resize ${name} with a short pause? "No" resizes it the plain way.`,
        // Only a stage that is known not to be production gets the short pause on Enter.
        defaultValue: knownNonProduction()
      });
    }
    if (!shortPause) {
      reports.push(
        args.databaseResize === 'plain' || mode === 'ask'
          ? plain('')
          : plain(
              '',
              `To pause writes for about ${eligibility.shortPauseSeconds} seconds instead, pass ${flagName()} short-pause; the deploy then takes about ${eligibility.extraMinutes} minutes longer.`
            )
      );
      continue;
    }

    work.push(async () => {
      tuiManager.info(
        `Database ${name} changes size (${sizeChange}) with a short pause, before CloudFormation records the new size. ${describeShortPause(eligibility)}${rollbackNote}`
      );
      const outcome = await runToEnd({ plan, io });
      tuiManager.success(outcome.message);
      const kept = await keptOf(io, name);
      if (kept.keptInstances) {
        tuiManager.info(
          `The previous instance bills until it is deleted. The first deploy after ${describeUtc(kept.deleteAfter!)} deletes it, and so does ${tuiManager.prettyCommand(`database:resize --finish --stage ${stage}`)}.`
        );
      }
      reports.push({ resourceName: name, mode: 'short-pause', sizeChange, detail: outcome.message, ...kept });
    });
  }
  return {
    run: async () => {
      for (const step of work) await step();
      return reports;
    }
  };
};

/** The decisions and the work in one call, for callers that have nothing to ask in between. */
export const resizeDatabasesBeforeCloudFormation = async (input: Parameters<typeof planDatabaseResizes>[0]) =>
  (await planDatabaseResizes(input)).run();

/**
 * After a deploy failed past the resize: says on which size each resized database runs now, read from AWS. Without
 * automatic rollback the database keeps its new size and the next deploy records it; with it, CloudFormation has
 * returned the database to the old size. Never throws: the deploy's own error is the one to report.
 */
export const describeDatabaseSizesAfterFailedDeploy = async (reports: DatabaseResizeReport[] | undefined) => {
  for (const { resourceName, mode } of reports ?? []) {
    if (mode !== 'short-pause') continue;
    try {
      const database = configManager.databases.find(({ name }) => name === resourceName);
      const plan = database && resizePlanFromConfig({ database, stackResources: stackManager.existingStackResources });
      if (!plan) continue;
      const rds = awsSdkManager.rds;
      const classes =
        plan.kind === 'rds'
          ? [(await rds.getInstance({ identifier: plan.instanceId }))?.DBInstanceClass]
          : await Promise.all(
              plan.instances.map(
                async ({ instanceId }) => (await rds.getInstance({ identifier: instanceId }))?.DBInstanceClass
              )
            );
      const wanted = plan.kind === 'rds' ? [plan.targetClass] : plan.instances.map(({ targetClass }) => targetClass);
      const now = [...new Set(classes.filter(Boolean))].join(', ');
      tuiManager.warn(
        classes.every((instanceClass, index) => instanceClass === wanted[index])
          ? `Database ${resourceName} was resized before this deploy failed and runs on ${now}. The stack's template still names the old size; the next successful deploy records the new one without touching the database.`
          : `Database ${resourceName} was resized before this deploy failed, and it runs on ${now} now: CloudFormation's rollback returned it to the size in the stack's template.`
      );
    } catch (error) {
      tuiManager.debug(`Could not read the size of database ${resourceName} after the failed deploy: ${error}`);
    }
  }
};

/**
 * Before a stack delete: removes what a database resize created outside CloudFormation (a temporary Aurora instance, an
 * unfinished copy, a kept previous instance), which would otherwise keep billing or make the delete fail.
 */
export const removeDatabaseResizeLeftoversBeforeDelete = async ({ bucketName }: { bucketName: string }) => {
  const io = createCliResizeIo({ bucketName });
  const record = await io.record.read();
  if (!Object.keys(record?.databases ?? {}).length && !record?.retainedBackups?.length) return;
  const notRemoved = await removeResizeLeftoversBeforeStackDelete({
    io,
    onProgress: (message) => tuiManager.info(message)
  });
  for (const problem of notRemoved) tuiManager.warn(problem);
};
