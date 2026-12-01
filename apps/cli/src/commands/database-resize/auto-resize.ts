import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import type { DatabaseResizeRecord, ResizeIo } from '@domain-services/database-resize/types';
import { configuredSizes } from '@domain-services/stacktape-features/database-resize/feature';
import {
  readDeployedSizes,
  setFrozenInstanceClasses
} from '@domain-services/stacktape-features/database-resize/deployed-sizes';
import { getDeployedSettingsRevision } from '@domain-services/stacktape-features/reconcile';
import { readStageSettingsRecord } from '@domain-services/stacktape-features/stage-records';
import type { AutoResizeDatabase, AutoResizeSettings } from '@helper-lambdas/databaseResize/contract';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { CliError } from '@utils/errors';
import { canAskForConfirmation } from '../_utils/agent-mode';
import { createCliResizeIo } from './io';

/**
 * Who owns a database's size while `autoResize` is on, in a deploy and a rollback.
 *
 * - The size the database runs on wins: `instanceSize` is the size it is created with. A deploy freezes the running
 *   sizes before it builds the template, so a deploy never moves a database back to `instanceSize`.
 * - When `autoResize` is removed from a database that runs on another size than the config's `instanceSize`, the deploy
 *   asks which to keep. A deploy that cannot ask stops, unless `--resize-to-configured-size` says to resize.
 * - A rollback keeps the running size of every database `autoResize` manages, whatever size the restored release had.
 */

type DeployArgs = { resizeToConfiguredSize?: boolean };

/** The databases the deployed release has `autoResize` on for, from its settings record. */
const deployedAutoResize = async (bucketName: string): Promise<AutoResizeDatabase[]> => {
  const revision = getDeployedSettingsRevision(deployedStackOverviewManager.stackInfoMap);
  if (!revision) return [];
  const settings = await readStageSettingsRecord({ bucketName, revision }).catch(() => undefined);
  return (settings?.features['database-resize'] as AutoResizeSettings | undefined)?.databases ?? [];
};

const describe = (sizes: Record<string, string>) => [...new Set(Object.values(sizes))].join(', ');

const readSizes = async ({
  database,
  io,
  record
}: {
  database: StpRelationalDatabase;
  io: ResizeIo;
  record: DatabaseResizeRecord | undefined;
}) => {
  const configured = configuredSizes(database, globalStateManager.targetStack.stackName);
  const running = await readDeployedSizes({
    resourceName: database.name,
    instanceIds: Object.keys(configured),
    describeInstanceClass: async (instanceId) => (await io.rds.describeInstance(instanceId))?.DBInstanceClass,
    record
  });
  const differing = Object.keys(running).filter((instanceId) => running[instanceId] !== configured[instanceId]);
  return { configured, running, differing };
};

type SizesOf = { configured: Record<string, string>; running: Record<string, string>; differing: string[] };

/**
 * The decisions of `freezeAutoResizedSizes`, with what it reads and how it talks to the person passed in. Returns the
 * sizes to freeze, by instance; throws when `autoResize` was removed and nobody decided which size to keep.
 */
export const decideDeployedSizes = async ({
  withAutoResize,
  removed,
  sizesOf,
  resizeToConfiguredSize,
  canAsk,
  confirm,
  info,
  warn,
  flagName
}: {
  withAutoResize: string[];
  removed: string[];
  sizesOf: (resourceName: string) => Promise<SizesOf>;
  resizeToConfiguredSize: boolean;
  canAsk: boolean;
  confirm: (message: string) => Promise<boolean>;
  info: (message: string) => void;
  warn: (message: string) => void;
  flagName: string;
}): Promise<Record<string, string>> => {
  const frozen: Record<string, string> = {};
  for (const name of withAutoResize) {
    const { configured, running, differing } = await sizesOf(name);
    Object.assign(frozen, running);
    if (differing.length) {
      info(
        `Database ${name} runs on ${describe(running)}, which autoResize chose. The configured instanceSize (${describe(configured)}) is the size it is created with, so this deploy keeps ${describe(running)}.`
      );
    }
  }
  for (const name of removed) {
    const { configured, running, differing } = await sizesOf(name);
    if (!differing.length) continue;
    const situation = `autoResize was removed from database ${name}. It runs on ${describe(running)}, and the config's instanceSize is ${describe(configured)}.`;
    if (resizeToConfiguredSize) {
      info(`${situation} This deploy resizes it to ${describe(configured)} (${flagName}).`);
      continue;
    }
    if (canAsk) {
      warn(situation);
      const resize = await confirm(
        `Resize ${name} to ${describe(configured)}? "No" stops the deploy so you can set instanceSize to ${describe(running)} instead.`
      );
      if (resize) continue;
    }
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'DATABASE_AUTO_RESIZE_REMOVED',
      message: `${situation} Stacktape does not resize a database back without your decision, so the deploy stopped before it changed anything.`,
      hints: [
        `To keep ${describe(running)}, set instanceSize to ${describe(running)} in the config and deploy again.`,
        `To resize it to ${describe(configured)}, deploy with ${flagName}.`
      ]
    });
  }
  return frozen;
};

/**
 * Before a deploy builds its template: freezes the running sizes of the databases with `autoResize`, and asks about each
 * database whose `autoResize` this deploy removes while it runs on another size than the config's.
 */
export const freezeAutoResizedSizes = async ({ bucketName }: { bucketName: string }) => {
  setFrozenInstanceClasses({});
  if (stackManager.stackActionType !== 'update') return;
  const withAutoResize = configManager.databases.filter(({ autoResize }) => autoResize);
  const deployed = await deployedAutoResize(bucketName);
  const removed = configManager.databases.filter(
    ({ name, autoResize }) => !autoResize && deployed.some(({ resourceName }) => resourceName === name)
  );
  if (!withAutoResize.length && !removed.length) return;
  const io = createCliResizeIo({ bucketName });
  const record = await io.record.read();
  const frozen = await decideDeployedSizes({
    withAutoResize: withAutoResize.map(({ name }) => name),
    removed: removed.map(({ name }) => name),
    sizesOf: (name) =>
      readSizes({ database: configManager.databases.find((database) => database.name === name)!, io, record }),
    resizeToConfiguredSize: Boolean((globalStateManager.args as DeployArgs).resizeToConfiguredSize),
    canAsk: canAskForConfirmation(),
    confirm: (message) => tuiManager.promptConfirm({ message, defaultValue: false }),
    info: (message) => tuiManager.info(message),
    warn: (message) => tuiManager.warn(message),
    flagName: tuiManager.prettyOption('resizeToConfiguredSize')
  });
  setFrozenInstanceClasses(frozen);
};

const instanceLogicalIds = (database: AutoResizeDatabase) =>
  database.kind === 'aurora'
    ? database.instanceIds.map((instanceId, index) => ({
        instanceId,
        logicalId: cfLogicalNames.auroraDbInstance(database.resourceName, index)
      }))
    : database.instanceIds.map((instanceId, index) => ({
        instanceId,
        logicalId:
          index === 0
            ? cfLogicalNames.dbInstance(database.resourceName)
            : cfLogicalNames.dbReplica(database.resourceName, index - 1)
      }));

/**
 * Sets the size each database instance runs on in a restored template, for every database the deployed release has
 * `autoResize` on for. Returns a line for each instance it changed.
 */
export const keepRunningSizesInTemplate = ({
  template,
  databases,
  running
}: {
  template: CloudFormationTemplate;
  databases: AutoResizeDatabase[];
  running: Record<string, string>;
}): string[] => {
  const lines: string[] = [];
  for (const database of databases) {
    for (const { instanceId, logicalId } of instanceLogicalIds(database)) {
      const properties = template.Resources[logicalId]?.Properties as { DBInstanceClass?: unknown } | undefined;
      const size = running[instanceId];
      if (!properties || !size || properties.DBInstanceClass === size) continue;
      lines.push(
        `Database ${database.resourceName} keeps ${size}, which autoResize chose. The release you roll back to had ${String(properties.DBInstanceClass)}.${
          releaseHasAutoResize(template)
            ? ''
            : ` That release does not use autoResize: a later deploy of a config without it resizes the database to that config's instanceSize, unless you set instanceSize to ${size}.`
        }`
      );
      properties.DBInstanceClass = size;
    }
  }
  return lines;
};

/**
 * Before a rollback uploads the template it restores: every database the deployed release has `autoResize` on for
 * keeps the size it runs on. Without this, CloudFormation would resize it to the size the old release recorded.
 */
export const keepAutoResizedSizesForRollback = async ({
  template,
  bucketName
}: {
  template: CloudFormationTemplate;
  bucketName: string;
}) => {
  const deployed = await deployedAutoResize(bucketName);
  if (!deployed.length) return;
  const io = createCliResizeIo({ bucketName });
  const record = await io.record.read();
  const running: Record<string, string> = {};
  for (const database of deployed) {
    Object.assign(
      running,
      await readDeployedSizes({
        resourceName: database.resourceName,
        instanceIds: database.instanceIds,
        describeInstanceClass: async (instanceId) => (await io.rds.describeInstance(instanceId))?.DBInstanceClass,
        record
      })
    );
  }
  for (const line of keepRunningSizesInTemplate({ template, databases: deployed, running })) tuiManager.info(line);
};

/** Whether the restored release has the database-resize workflow, and with it `autoResize`. */
const releaseHasAutoResize = (template: CloudFormationTemplate) =>
  Boolean(template.Resources[cfLogicalNames.lambda('stp_databaseResize')]);
