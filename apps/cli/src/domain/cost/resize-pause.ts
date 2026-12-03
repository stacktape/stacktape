import { boundedText, FINDING_TEXT_LIMITS, type Finding } from '@stacktape/cost/findings';
import { errorName } from '@stacktape/cost/stage-reads';
import { checkResizeEligibility, type Eligibility } from '@domain-services/database-resize/eligibility';
import type { ResizeIo, ResizeRdsApi } from '@domain-services/database-resize/types';

/** The warning `oversized-database` gives about the restart before anyone checked which resize applies. */
const GENERAL_RESIZE_WARNING = 'A plain resize restarts the database';

const pauseWarning = (eligibility: Eligibility) =>
  eligibility.eligible === true
    ? `This database can move with a pause of about ${eligibility.shortPauseSeconds} seconds instead of about ${eligibility.plainPauseSeconds}: change \`instanceSize\`, then run \`stacktape database resize\`, or deploy with \`--database-resize short-pause\` (about ${eligibility.extraMinutes} minutes longer). The previous instance bills until the first deploy after 24 hours.`
    : `This database needs a plain resize, about two minutes without connections: ${eligibility.reason.replace(/\.$/, '')}.`;

/**
 * For each priced database move, whether it can happen with a pause of seconds (`database-resize`'s read-only check),
 * in place of the general warning about the restart. A check that fails says so instead. Only
 * the CLI runs this: the check lives in the CLI, and it changes words, never a figure.
 */
export const withResizePause = async (findings: Finding[], rds: ResizeRdsApi): Promise<Finding[]> => {
  const io = {
    rds,
    record: {
      read: async () => undefined,
      write: async () => {
        throw new Error('A cost scan writes nothing.');
      }
    },
    now: () => Date.now(),
    sleep: async () => {},
    confirmLock: async () => {}
  } satisfies ResizeIo;
  const annotated: Finding[] = [];
  for (const finding of findings) {
    const targetClass = finding.kind === 'change' ? finding.edits[0]?.set : undefined;
    if (
      finding.ruleId !== 'oversized-database' ||
      finding.kind !== 'change' ||
      finding.monthlySavingUsd === null ||
      !finding.resourceName ||
      !finding.physicalResourceId ||
      targetClass?.state !== 'present' ||
      typeof targetClass.value !== 'string'
    ) {
      annotated.push(finding);
      continue;
    }
    let warning: string;
    try {
      warning = pauseWarning(
        await checkResizeEligibility({
          plan: {
            kind: 'rds',
            resourceName: finding.resourceName,
            instanceId: finding.physicalResourceId,
            targetClass: targetClass.value,
            replicas: []
          },
          io
        })
      );
    } catch (error) {
      warning = `Whether this database can move with a short pause could not be checked (${errorName(error)}); a plain resize takes about two minutes without connections.`;
    }
    annotated.push({
      ...finding,
      warnings: finding.warnings.map((existing) =>
        existing.startsWith(GENERAL_RESIZE_WARNING) ? boundedText(warning, FINDING_TEXT_LIMITS.warning) : existing
      )
    });
  }
  return annotated;
};
