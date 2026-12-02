import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { templateManager } from '@domain-services/template-manager';
import type { DatabaseResizeRecord, ResizeIo } from '@domain-services/database-resize/types';
import { configuredSizes } from '@domain-services/stacktape-features/database-resize/feature';
import {
  readDeployedSizes,
  setFrozenInstanceClasses
} from '@domain-services/stacktape-features/database-resize/deployed-sizes';
import { getDeployedSettingsRevision } from '@domain-services/stacktape-features/reconcile';
import { readStageSettingsRecord } from '@domain-services/stacktape-features/stage-records';
import type { StageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import type { AutoResizeDatabase, AutoResizeSettings } from '@helper-lambdas/databaseResize/contract';
import { placeInBounds } from '@helper-lambdas/databaseResize/sizes';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { CliError } from '@utils/errors';
import { canAskForConfirmation } from '../_utils/agent-mode';
import { createCliResizeIo } from './io';

/**
 * Who owns a database's size while `autoResize` is on, in a deploy and a rollback.
 *
 * - The size the database runs on wins: `instanceSize` is the size it is created with. A deploy keeps the size the
 *   deployed template names, even where the database runs on another one, so CloudFormation has no size to change, and
 *   a failed deploy's rollback none to undo. A deploy that finishes a half-way resize records the size it moves to.
 * - When `autoResize` is removed from a database that runs on another size than the config's `instanceSize`, the deploy
 *   asks which to keep. A deploy that cannot ask stops, unless `--resize-to-configured-size` says to resize.
 * - A rollback keeps the size of every database `autoResize` manages, whatever size the restored release had.
 */

type DeployArgs = { resizeToConfiguredSize?: boolean };

/**
 * The databases the deployed release has `autoResize` on for, from its settings record. A record that cannot be read
 * stops the operation: taking it for "no autoResize" would resize a database back without a decision.
 */
const deployedAutoResize = (bucketName: string) =>
  readDeployedAutoResize({
    revision: getDeployedSettingsRevision(deployedStackOverviewManager.stackInfoMap),
    read: (revision) => readStageSettingsRecord({ bucketName, revision })
  });

export const readDeployedAutoResize = async ({
  revision,
  read
}: {
  revision: string | undefined;
  read: (revision: string) => Promise<StageSettingsRecord | undefined>;
}): Promise<AutoResizeDatabase[]> => {
  if (!revision) return [];
  const settings = await read(revision).catch((error: unknown) => {
    throw settingsUnreadableError(revision, error instanceof Error ? error.message : String(error));
  });
  if (!settings) throw settingsUnreadableError(revision, 'it is missing or not valid');
  return (settings.features['database-resize'] as AutoResizeSettings | undefined)?.databases ?? [];
};

const settingsUnreadableError = (revision: string, problem: string) =>
  new CliError({
    category: 'STACK',
    code: 'DATABASE_AUTO_RESIZE_SETTINGS_UNREADABLE',
    message: `Stacktape could not read the stage settings of the deployed release (${revision}): ${problem}. Without them it cannot tell which databases autoResize manages, so it stopped before it changed anything.`,
    hints: ['Check access to the stack’s deployment bucket and run the command again.']
  });

const describe = (sizes: Record<string, string>) => [...new Set(Object.values(sizes))].join(', ');

const readSizes = async ({
  database,
  io,
  record,
  deployedTemplate
}: {
  database: StpRelationalDatabase;
  io: ResizeIo;
  record: DatabaseResizeRecord | undefined;
  deployedTemplate: CloudFormationTemplate;
}): Promise<SizesOf> => {
  const configured = configuredSizes(database, globalStateManager.targetStack.stackName);
  const running = await readDeployedSizes({
    resourceName: database.name,
    instanceIds: Object.keys(configured),
    describeInstanceClass: async (instanceId) => (await io.rds.describeInstance(instanceId))?.DBInstanceClass,
    record
  });
  const differing = Object.keys(running).filter((instanceId) => running[instanceId] !== configured[instanceId]);
  return {
    configured,
    running,
    templated: templatedSizes({
      template: deployedTemplate,
      database: {
        resourceName: database.name,
        kind: database.engine.type.startsWith('aurora') ? 'aurora' : 'rds',
        instanceIds: Object.keys(configured)
      }
    }),
    moving: record?.databases[database.name]?.phase === 'in-progress',
    ...(database.autoResize && {
      bounds: { smallest: database.autoResize.smallest, largest: database.autoResize.largest }
    }),
    differing
  };
};

export type SizesOf = {
  /** `instanceSize` of each instance in the config. */
  configured: Record<string, string>;
  /** The size each instance runs on, or moves to while a resize of it is half-way. */
  running: Record<string, string>;
  /** The size the deployed template names for each instance. */
  templated: Record<string, string>;
  /** A resize of the database is half-way: this deploy finishes it. */
  moving: boolean;
  bounds?: { smallest: string; largest: string };
  /** The instances whose running size is not `instanceSize`. */
  differing: string[];
};

/** The size the deployed template names for each instance of the database. */
const templatedSizes = ({
  template,
  database
}: {
  template: CloudFormationTemplate;
  database: Pick<AutoResizeDatabase, 'resourceName' | 'kind' | 'instanceIds'>;
}): Record<string, string> =>
  Object.fromEntries(
    instanceLogicalIds(database).flatMap(({ instanceId, logicalId }) => {
      const size = (template.Resources[logicalId]?.Properties as { DBInstanceClass?: unknown } | undefined)
        ?.DBInstanceClass;
      return typeof size === 'string' ? [[instanceId, size]] : [];
    })
  );

/** What a deploy says about a database that runs on another size than `instanceSize`. Never that autoResize chose it. */
const keptSizeLine = ({
  name,
  running,
  configured,
  bounds
}: { name: string } & Pick<SizesOf, 'running' | 'configured' | 'bounds'>) => {
  const sizes = describe(running);
  const places = bounds ? Object.values(running).map((size) => placeInBounds(size, bounds)) : [];
  if (bounds && places.includes('above')) {
    return `Database ${name} runs on ${sizes}, above the largest size autoResize allows (${bounds.largest}). This deploy keeps ${sizes}; autoResize proposes the move to ${bounds.largest}.`;
  }
  if (bounds && places.includes('below')) {
    return `Database ${name} runs on ${sizes}, below the smallest size autoResize allows (${bounds.smallest}). This deploy keeps ${sizes}; autoResize proposes the move to ${bounds.smallest}.`;
  }
  return `Database ${name} runs on ${sizes}. While autoResize is on, a deploy keeps the size it runs on: instanceSize (${describe(configured)}) is only the size it is created with.`;
};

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
    const { configured, running, templated, moving, bounds, differing } = await sizesOf(name);
    // The template keeps the size it names, so CloudFormation has no size to change in this deploy and none to undo
    // when it fails. A half-way resize is the exception: this deploy finishes it and records the size it moved to.
    Object.assign(frozen, moving ? running : { ...running, ...templated });
    if (differing.length) info(keptSizeLine({ name, running, configured, bounds }));
  }
  for (const name of removed) {
    const { configured, running, templated, differing } = await sizesOf(name);
    if (!differing.length) continue;
    const situation = `autoResize was removed from database ${name}. It runs on ${describe(running)}, and the config's instanceSize is ${describe(configured)}.`;
    if (Object.keys(configured).every((instanceId) => templated[instanceId] === configured[instanceId])) {
      // CloudFormation changes only what the template changes, and the template names that size already.
      throw new CliError({
        category: 'CONFIG_VALIDATION',
        code: 'DATABASE_AUTO_RESIZE_REMOVED',
        message: `${situation} The stack's template already names ${describe(configured)}, so CloudFormation would not resize it, and the deploy stopped before it changed anything.`,
        hints: [
          `To keep ${describe(running)}, set instanceSize to ${describe(running)} in the config and deploy again.`,
          `To resize it to ${describe(configured)}, set instanceSize to ${describe(running)} and deploy, then set it to ${describe(configured)} and deploy again. That deploy resizes it.`
        ]
      });
    }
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
      readSizes({
        database: configManager.databases.find((database) => database.name === name)!,
        io,
        record,
        deployedTemplate: templateManager.oldTemplate
      }),
    resizeToConfiguredSize: Boolean((globalStateManager.args as DeployArgs).resizeToConfiguredSize),
    canAsk: canAskForConfirmation(),
    confirm: (message) => tuiManager.promptConfirm({ message, defaultValue: false }),
    info: (message) => tuiManager.info(message),
    warn: (message) => tuiManager.warn(message),
    flagName: tuiManager.prettyOption('resizeToConfiguredSize')
  });
  setFrozenInstanceClasses(frozen);
};

const instanceLogicalIds = (database: Pick<AutoResizeDatabase, 'resourceName' | 'kind' | 'instanceIds'>) =>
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
 * Keeps the size of each database instance in a restored template, for every database the deployed release has
 * `autoResize` on for. A restored release with `autoResize` gets the size the deployed template names, so CloudFormation
 * changes no size in the rollback nor in its own rollback. A release without it gets the size the database runs on:
 * from then on the template must say it. Returns a line for each instance whose restored size was another.
 */
export const keepRunningSizesInTemplate = ({
  template,
  databases,
  running,
  deployedTemplate
}: {
  template: CloudFormationTemplate;
  databases: AutoResizeDatabase[];
  running: Record<string, string>;
  deployedTemplate: CloudFormationTemplate;
}): string[] => {
  const lines: string[] = [];
  const keepsAutoResize = releaseHasAutoResize(template);
  for (const database of databases) {
    const templated = templatedSizes({ template: deployedTemplate, database });
    for (const { instanceId, logicalId } of instanceLogicalIds(database)) {
      const properties = template.Resources[logicalId]?.Properties as { DBInstanceClass?: unknown } | undefined;
      const runsOn = running[instanceId];
      const size = (keepsAutoResize ? templated[instanceId] : undefined) ?? runsOn;
      if (!properties || !size || properties.DBInstanceClass === size) continue;
      if (runsOn && properties.DBInstanceClass !== runsOn) {
        lines.push(
          `Database ${database.resourceName} keeps ${runsOn}, the size it runs on. The release you roll back to had ${String(properties.DBInstanceClass)}.${
            keepsAutoResize
              ? ''
              : ` That release does not use autoResize: a later deploy of a config without it resizes the database to that config's instanceSize, unless you set instanceSize to ${runsOn}.`
          }`
        );
      }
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
  for (const line of keepRunningSizesInTemplate({
    template,
    databases: deployed,
    running,
    deployedTemplate: templateManager.oldTemplate
  })) {
    tuiManager.info(line);
  }
};

/** Whether the restored release has the database-resize workflow, and with it `autoResize`. */
const releaseHasAutoResize = (template: CloudFormationTemplate) =>
  Boolean(template.Resources[cfLogicalNames.lambda('stp_databaseResize')]);
