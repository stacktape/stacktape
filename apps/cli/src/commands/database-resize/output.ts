import type { Eligibility } from '@domain-services/database-resize/eligibility';
import type { ResizeOutcome, ResizeProgress } from '@domain-services/database-resize/run';
import type { DatabaseResizeRecord } from '@domain-services/database-resize/types';
import { MEASURED_RESIZE } from '@domain-services/database-resize/eligibility';
import { tuiManager } from '@application-services/tui-manager';
import { CliError } from '@utils/errors';

/** How often a step that is still waiting is printed again, so a CI log never looks hung. */
const REPEAT_WAITING_MS = 2 * 60_000;

const minutes = (seconds: number) => {
  const rounded = Math.round(seconds / 30) / 2;
  return `${rounded} minute${rounded === 1 ? '' : 's'}`;
};

/** `db.t4g.micro → db.t4g.small`, or one such pair per instance when they differ. */
export const describeSizeChange = (classes: Record<string, string>, targets: Record<string, string>) => {
  const changes = Object.entries(targets)
    .filter(([instanceId, target]) => classes[instanceId] !== undefined && classes[instanceId] !== target)
    .map(([instanceId, target]) => ({ instanceId, change: `${classes[instanceId]} → ${target}` }));
  const distinct = [...new Set(changes.map(({ change }) => change))];
  if (distinct.length <= 1) return distinct[0] ?? '';
  return changes.map(({ instanceId, change }) => `${instanceId}: ${change}`).join(', ');
};

export const describePlainResize = (kind: 'aurora' | 'rds') =>
  `AWS restarts it on the new size: about ${minutes(MEASURED_RESIZE[kind].plainPauseSeconds)} without connections.`;

/** What the short-pause path does to this database, with the measured numbers. They vary, and the text says so. */
export const describeShortPause = (eligibility: Extract<Eligibility, { eligible: true }>) =>
  eligibility.path === 'aurora-temporary-instance'
    ? `A temporary instance serves while the original changes size. Writes pause twice for a few seconds, about ${eligibility.shortPauseSeconds} seconds in total when we measured it; it varies with load. It takes about ${eligibility.extraMinutes} minutes.`
    : `AWS builds a copy on the new size and switches to it. Writes pause for about ${eligibility.shortPauseSeconds} seconds when we measured it; it varies with load. It takes about ${eligibility.extraMinutes} minutes. The previous instance is kept, at its normal price, until \`stacktape database resize --finish\` or the first deploy after 24 hours deletes it; its backups are kept.`;

/**
 * What happens to the automated backups of a deleted previous instance: AWS keeps them for the retention the instance
 * had. A stack delete removes them with the stage.
 */
export const describeKeptBackups = (record: DatabaseResizeRecord | undefined, resourceName: string) => {
  const days = Math.max(
    0,
    ...(record?.retainedBackups ?? [])
      .filter((backup) => backup.resourceName === resourceName)
      .map(({ retentionDays }) => retentionDays ?? 0)
  );
  return days
    ? `AWS keeps its automated backups for ${days} day${days === 1 ? '' : 's'}, the backup retention of ${resourceName}, so you can restore to a time before the resize until then. Deleting the stage deletes them too.`
    : 'Its automated backups stay until their retention ends, so a restore to a time before the resize is still possible. Deleting the stage deletes them too.';
};

/**
 * Prints each step once when it happens, and a waiting step again every two minutes with how long it has waited. Plain
 * lines, so they show the same in a terminal, in CI and in agent output.
 */
export const createProgressPrinter = (resourceName: string, now: () => number = Date.now) => {
  let waiting: { message: string; since: number; printedAt: number } | undefined;
  return (progress: ResizeProgress) => {
    if (progress.status === 'acted') {
      waiting = undefined;
      tuiManager.info(`Database resize (${resourceName}): ${progress.message}`);
      return;
    }
    const at = now();
    if (waiting?.message !== progress.message) {
      waiting = { message: progress.message, since: at, printedAt: at };
      tuiManager.info(`Database resize (${resourceName}): ${progress.message}`);
      return;
    }
    if (at - waiting.printedAt >= REPEAT_WAITING_MS) {
      waiting.printedAt = at;
      tuiManager.info(
        `Database resize (${resourceName}): ${progress.message} (${Math.round((at - waiting.since) / 60_000)} min)`
      );
    }
  };
};

/** A resize that stopped: what is in the way, what to do, and where to see the state. */
export const blockedResizeError = (
  resourceName: string,
  outcome: Extract<ResizeOutcome, { status: 'blocked' }>,
  { inDeploy }: { inDeploy: boolean }
) =>
  new CliError({
    category: 'STACK',
    code: 'DATABASE_RESIZE_STOPPED',
    message: `The resize of database ${resourceName} stopped: ${outcome.reason}`,
    hints: [
      ...outcome.whatToDo,
      ...(inDeploy ? ['CloudFormation was not started, so nothing else of this deploy was applied.'] : []),
      `${tuiManager.prettyCommand('database:resize --status')} shows what is in progress.`
    ],
    data: { databaseResize: { resourceName, reasonCode: outcome.code } }
  });
