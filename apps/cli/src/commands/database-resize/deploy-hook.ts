import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { ResizeIo, ResizePlan } from '@domain-services/database-resize/types';
import { RESIZE_TAG_KEY, RESIZE_TAG_PREVIOUS } from '@domain-services/database-resize/types';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { checkResizeEligibility } from '@domain-services/database-resize/eligibility';
import {
  listPendingResizes,
  purgeResizeLeftoversAfterStackDelete,
  runKeptInstanceCleanup,
  runResize,
  unfinishedResizes,
  withUntrackedLeftovers
} from '@domain-services/database-resize/run';
import { holdStackLock } from '@domain-services/stack-operation-lock';
import { isStageMarkedProduction } from '@domain-services/stacktape-features/stage-records';
import { parseStageType } from '@stacktape/console-api/stages';
import { tagNames } from '@stacktape/naming/tag-names';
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

export const describeUtc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The config, the Console and the name decide, unless the stage's production mark says production: a failed promotion
 * leaves the mark while the config may say non-production again, and the stage counts as production until a deploy
 * that says otherwise succeeds.
 */
const knownNonProduction = async (bucketName: string) =>
  isKnownNonProductionStage({
    stageName: globalStateManager.targetStack.stage,
    explicitStageType: parseStageType(configManager.stackConfig?.stageType),
    consoleStageType: parseStageType(configManager.consoleStageType)
  }) && !(await isStageMarkedProduction(bucketName));

const runToEnd = async ({ plan, io }: { plan: ResizePlan; io: ResizeIo }) => {
  const outcome = await runResize({ plan, io, onProgress: createProgressPrinter(plan.resourceName) });
  if (outcome.status === 'blocked') throw blockedResizeError(plan.resourceName, outcome, { inDeploy: true });
  return outcome;
};

/**
 * The sizes each instance of the plan has now, where they differ from the plan's targets. Empty when they all match.
 */
export const sizesDifferingFromPlan = async (plan: ResizePlan, io: ResizeIo) => {
  const targets =
    plan.kind === 'aurora'
      ? plan.instances
      : [{ instanceId: plan.instanceId, targetClass: plan.targetClass }, ...plan.replicas];
  const differing: string[] = [];
  for (const { instanceId, targetClass } of targets) {
    const live = (await io.rds.describeInstance(instanceId))?.DBInstanceClass;
    if (live !== targetClass) differing.push(`${instanceId} runs on ${live ?? 'nothing'}, not ${targetClass}`);
  }
  return differing;
};

/** A resize that finished on other sizes than the template holds: CloudFormation would not correct it. */
const sizeDiffersError = (name: string, differing: string[]) =>
  new CliError({
    category: 'STACK',
    code: 'DATABASE_RESIZE_SIZE_DIFFERS',
    message: `The resize of database ${name} finished, but on other sizes than this deploy's template holds: ${differing.join('; ')}. CloudFormation would not change them, so the deploy stopped before it changed anything else.`,
    hints: [
      `Set ${name} to the sizes it runs on now and deploy, or run ${tuiManager.prettyCommand('database:resize --finish')} and then ${tuiManager.prettyCommand('database:resize')} to move it to the sizes in the config.`
    ]
  });

/** The short pause was asked for explicitly and is not possible: a plain restart needs its own decision. */
const shortPauseUnavailableError = (name: string, reason: string) =>
  new CliError({
    category: 'STACK',
    code: 'DATABASE_RESIZE_SHORT_PAUSE_UNAVAILABLE',
    message: `Database ${name} cannot be resized with a short pause: ${reason}`,
    hints: [
      `Pass ${tuiManager.prettyOption('databaseResize')} plain to resize it the plain way. ${describePlainResize(
        configManager.databases.find((database) => database.name === name)?.engine.type.startsWith('aurora')
          ? 'aurora'
          : 'rds'
      )}`
    ]
  });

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
  // A resize of a database the config no longer has was refused when the deploy started (`refuseOverUnfinishedResize`).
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
    const plan = resizePlanFromConfig({
      database,
      stackResources: stackManager.existingStackResources,
      template: newTemplate
    });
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
        // A resize started for other sizes (the config changed meanwhile) can end on sizes the template does not hold.
        const differing = await sizesDifferingFromPlan(plan, io);
        if (differing.length) throw sizeDiffersError(name, differing);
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

    const explicitShortPause = args.databaseResize === 'short-pause';
    if (eligibility.eligible === false) {
      if (explicitShortPause) throw shortPauseUnavailableError(name, eligibility.reason);
      reports.push(
        eligibility.code === 'writer-not-resized'
          ? plain(eligibility.reason)
          : plain(`A resize with a short pause is not possible here: ${eligibility.reason}`)
      );
      continue;
    }
    if (entry?.kept) {
      if (explicitShortPause) {
        throw shortPauseUnavailableError(
          name,
          `the instance from before the last resize is still kept until ${describeUtc(entry.kept.deleteAfter)}. Delete it first with ${tuiManager.prettyCommand('database:resize --finish')}.`
        );
      }
      reports.push(
        plain(
          `A resize with a short pause is not possible now: the instance from before the last resize is still kept until ${describeUtc(entry.kept.deleteAfter)}.`,
          `Delete it first with ${tuiManager.prettyCommand('database:resize --finish')} to use the short pause again.`
        )
      );
      continue;
    }
    if (change.otherChanges.length) {
      if (explicitShortPause) {
        throw shortPauseUnavailableError(
          name,
          `this deploy changes more of the database than its size (${change.otherChanges.slice(0, 4).join(', ')}). Deploy the size change on its own.`
        );
      }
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
    const nonProduction = await knownNonProduction(bucketName);
    const mode = chooseResizeMode({
      flag: args.databaseResize,
      canAsk: canAskForConfirmation(),
      autoConfirm: !!args.autoConfirmOperation,
      knownNonProduction: nonProduction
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
        defaultValue: nonProduction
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
      const differing = await sizesDifferingFromPlan(plan, io);
      if (differing.length) throw sizeDiffersError(name, differing);
      tuiManager.success(outcome.message);
      const kept = await keptOf(io, name);
      if (kept.keptInstances) {
        tuiManager.info(
          `The previous instance keeps billing until it is deleted: by ${tuiManager.prettyCommand(`database:resize --finish --stage ${stage}`)}, or by the first deploy after ${describeUtc(kept.deleteAfter!)}.`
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

const UNFINISHED_HINT_BY_OPERATION: Record<string, string> = {
  deploy:
    'CloudFormation must not change a database in the middle of a resize, so the deploy stopped before it changed anything.',
  rollback:
    'CloudFormation must not change a database in the middle of a resize, so the rollback stopped before it changed anything.',
  delete:
    'Deleting the stack now would leave what the resize created outside CloudFormation, so the delete stopped before it changed anything.'
};

const unfinishedResizeError = ({ names, operation }: { names: string[]; operation: string }) =>
  new CliError({
    category: 'STACK',
    code: 'DATABASE_RESIZE_UNFINISHED',
    message: `A resize of database ${names.join(', ')} is not finished. ${UNFINISHED_HINT_BY_OPERATION[operation] ?? UNFINISHED_HINT_BY_OPERATION.deploy}`,
    hints: [
      `Finish it with ${tuiManager.prettyCommand('database:resize')} (or ${tuiManager.prettyCommand('database:resize --finish')} where the config is not at hand), then run the ${operation} again.`,
      `To undo it instead, set the database back to its previous size in the config and run ${tuiManager.prettyCommand('database:resize')}.`,
      `If the database was deleted outside Stacktape, ${tuiManager.prettyCommand('database:resize --finish')} removes the record of its resize.`
    ]
  });

/**
 * Stops a rollback, a CloudFormation rollback, a delete or a deploy that cannot continue the resize, while a database
 * resize is started and not finished. Nothing is changed. A stack without a deployment bucket has no record.
 */
export const refuseOverUnfinishedResize = async ({
  bucketName,
  operation,
  continuable = []
}: {
  bucketName: string;
  operation: 'deploy' | 'rollback' | 'delete';
  /** Databases whose resize the operation continues itself: a full deploy of a config that still has them. */
  continuable?: string[];
}) => {
  if (!(await awsSdkManager.s3.bucketExists({ bucketName }))) return;
  const io = createCliResizeIo({ bucketName, confirmLock: async () => {} });
  const unfinished = unfinishedResizes(await io.record.read()).filter(
    ({ resourceName }) => !continuable.includes(resourceName)
  );
  if (unfinished.length)
    throw unfinishedResizeError({ names: unfinished.map(({ resourceName }) => resourceName), operation });
};

const DELETE_STATES = ['DELETE_IN_PROGRESS', 'DELETE_FAILED', 'DELETE_COMPLETE'];
/**
 * What a kept previous instance, or the backups kept of one, can still hold when CloudFormation deletes the stack: the
 * database's groups, its security group, and the network its interface is in. Seen on AWS: the subnet, parameter and
 * security groups fail while a kept instance exists, and a MySQL option group while kept backups do.
 */
const HELD_BY_KEPT_COPIES = new Set([
  'AWS::RDS::OptionGroup',
  'AWS::RDS::DBSubnetGroup',
  'AWS::RDS::DBParameterGroup',
  'AWS::EC2::SecurityGroup',
  'AWS::EC2::VPCGatewayAttachment',
  'AWS::EC2::Subnet',
  'AWS::EC2::SubnetRouteTableAssociation',
  'AWS::EC2::RouteTable',
  'AWS::EC2::Route',
  'AWS::EC2::InternetGateway',
  'AWS::EC2::VPC'
]);
/** How long a finished stack delete waits for CloudFormation to record its databases as deleted. */
const DATABASE_DELETE_WAIT_MS = 15 * 60_000;

/**
 * What a stack delete does about database resizes. Before the delete: refuses while a resize is unfinished, and reads
 * the record. Previous instances and retained backups that AWS shows with the resize's tag and this stack's tags are
 * added, for a record an earlier, unfinished delete lost. Nothing is deleted before CloudFormation has accepted the
 * delete and removed the databases: a refused delete leaves every recovery copy, and the record stays in the bucket.
 *
 * Afterwards it deletes the previous instances that were kept and the automated backups kept of them, also after a
 * delete that failed on another resource once the databases are gone. A MySQL or MariaDB option group stays in use until
 * AWS has deleted those backups and the deleted instances' own snapshots, which takes minutes, so CloudFormation can fail
 * on it. Then `afterFailedDelete` waits for AWS and says to run the delete once more.
 */
export const prepareDatabaseResizesForDelete = async ({
  bucketName,
  stackId,
  stackResources
}: {
  bucketName: string;
  stackId: string;
  stackResources: {
    ResourceType?: string;
    LogicalResourceId?: string;
    PhysicalResourceId?: string;
    rdsInstanceDetail?: { DbiResourceId?: string };
  }[];
}) => {
  const bucketExists = await awsSdkManager.s3.bucketExists({ bucketName });
  if (bucketExists) await refuseOverUnfinishedResize({ bucketName, operation: 'delete' });
  const base = createCliResizeIo({ bucketName, confirmLock: async () => {} });
  const stackTags = [
    { Key: RESIZE_TAG_KEY, Value: RESIZE_TAG_PREVIOUS },
    { Key: tagNames.globallyUniqueStackHash(), Value: globalStateManager.targetStack.globallyUniqueStackHash }
  ];
  const recorded = bucketExists ? await base.record.read() : undefined;
  // Only a stack with RDS resources can have copies a resize kept: after an earlier delete removed its databases, the
  // groups a kept copy still uses stay in the stack. Other stacks make no RDS call and need no RDS permissions.
  const hasRdsResources = stackResources.some(({ ResourceType }) => ResourceType?.startsWith('AWS::RDS::'));
  const record =
    recorded || hasRdsResources
      ? withUntrackedLeftovers({
          record: recorded,
          instances: await base.rds.findInstancesTagged(stackTags),
          backups: await base.rds.findRetainedBackupsTagged(stackTags),
          now: Date.now()
        })
      : undefined;
  if (!record || (!Object.keys(record.databases).length && !record.retainedBackups?.length)) return undefined;
  const stackInstances = stackResources
    .filter(({ ResourceType }) => ResourceType === 'AWS::RDS::DBInstance')
    .flatMap(({ rdsInstanceDetail }) => (rdsInstanceDetail?.DbiResourceId ? [rdsInstanceDetail.DbiResourceId] : []));
  const { rds } = base;
  const stackDatabases = stackResources.flatMap(({ ResourceType, LogicalResourceId, PhysicalResourceId }) =>
    (ResourceType === 'AWS::RDS::DBInstance' || ResourceType === 'AWS::RDS::DBCluster') &&
    LogicalResourceId &&
    PhysicalResourceId
      ? [
          {
            cluster: ResourceType === 'AWS::RDS::DBCluster',
            logicalId: LogicalResourceId,
            physicalId: PhysicalResourceId
          }
        ]
      : []
  );
  /**
   * The stack's databases that CloudFormation has not deleted: not `DELETE_COMPLETE` in the stack, or still in RDS. A
   * database the stack retains (`DELETE_SKIPPED`) counts as not deleted, so the copies a resize kept of it stay.
   */
  const databasesLeft = async () => {
    const statuses = new Map(
      (await awsSdkManager.cloudFormation.getResources(stackId)).map(({ LogicalResourceId, ResourceStatus }) => [
        LogicalResourceId,
        ResourceStatus
      ])
    );
    const left: string[] = [];
    for (const { cluster, logicalId, physicalId } of stackDatabases) {
      const inRds = cluster ? await rds.describeCluster(physicalId) : await rds.describeInstance(physicalId);
      if (statuses.get(logicalId) !== 'DELETE_COMPLETE' || inRds) left.push(physicalId);
    }
    return left;
  };
  const io: ResizeIo = {
    ...base,
    // The bucket is emptied once CloudFormation has the delete: the record read before it is used, in memory.
    record: { read: async () => record, write: async () => {} },
    // A recovery copy may be deleted only once CloudFormation is deleting this very stack and its databases are gone.
    confirmLock: async () => {
      const stack = await awsSdkManager.cloudFormation.getDetails(stackId);
      const left = !stack || DELETE_STATES.includes(stack.StackStatus ?? '') ? await databasesLeft() : undefined;
      if (!left || left.length) {
        throw new CliError({
          category: 'STACK',
          code: 'DATABASE_RESIZE_DELETE_NOT_DONE',
          message: left
            ? `CloudFormation has not deleted ${left.join(', ')} yet, so what a database resize kept stays.`
            : `The stack is ${stack?.StackStatus}, not being deleted, so what a database resize kept stays.`
        });
      }
    }
  };
  const purge = (waitFor: string[]) =>
    purgeResizeLeftoversAfterStackDelete({ record, io, waitFor, onProgress: (message) => tuiManager.info(message) });
  const keptCopies = [
    ...Object.values(record.databases).flatMap(({ kept }) => kept?.instances.map(({ instanceId }) => instanceId) ?? []),
    ...(record.retainedBackups ?? []).map(({ instanceId }) => `the automated backups of ${instanceId}`)
  ];
  return {
    /**
     * A kept previous instance holds the database's groups until it is deleted, after the database. The stack delete
     * then fails on them, so it must not finish in the background, where that failure would go unseen.
     */
    keepsInstances: Object.values(record.databases).some(({ kept }) => !!kept?.instances.length),
    afterDelete: async () => {
      // The delete can return while CloudFormation still records the database as deleted; it takes seconds.
      const waitUntil = io.now() + DATABASE_DELETE_WAIT_MS;
      while (io.now() < waitUntil) {
        const stack = await awsSdkManager.cloudFormation.getDetails(stackId);
        if (stack?.StackStatus !== 'DELETE_IN_PROGRESS' || !(await databasesLeft()).length) break;
        await io.sleep(10_000);
      }
      for (const problem of await purge([])) tuiManager.warn(problem);
    },
    /**
     * After CloudFormation failed the delete: deletes what resizes kept once the databases are gone, whatever else
     * failed. True when every failed resource is one the kept copies held, and the delete may run once more.
     */
    afterFailedDelete: async (): Promise<boolean> => {
      const stack = await awsSdkManager.cloudFormation.getDetails(stackId);
      if (stack?.StackStatus !== 'DELETE_FAILED') return false;
      const left = await databasesLeft();
      if (left.length) {
        tuiManager.warn(
          `CloudFormation did not delete ${left.join(', ')}, so what database resizes kept stays: ${keptCopies.join(', ')}. The next ${tuiManager.prettyCommand('delete')} deletes it once CloudFormation has deleted the database.`
        );
        return false;
      }
      const failed = (await awsSdkManager.cloudFormation.getResources(stackId)).filter(
        ({ ResourceStatus }) => ResourceStatus === 'DELETE_FAILED'
      );
      const heldByKeptCopies =
        failed.length > 0 && failed.every(({ ResourceType }) => HELD_BY_KEPT_COPIES.has(ResourceType ?? ''));
      const optionGroup = failed.some(({ ResourceType }) => ResourceType === 'AWS::RDS::OptionGroup');
      tuiManager.info(
        !heldByKeptCopies
          ? 'CloudFormation did not finish the delete, but it deleted the databases. Deleting what database resizes kept now.'
          : optionGroup
            ? "The database's option group is still in use by the backups of deleted instances. Deleting the ones a resize kept and waiting for AWS to remove the rest, then deleting the stack again."
            : "The database's groups are still in use by the previous instance a resize kept. Deleting it, then deleting the stack again."
      );
      // AWS deletes the backups and snapshots of deleted instances minutes later; only an option group waits for them.
      const problems = await purge(heldByKeptCopies && optionGroup ? stackInstances : []);
      for (const problem of problems) tuiManager.warn(problem);
      return heldByKeptCopies && !problems.length;
    }
  };
};
