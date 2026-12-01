import {
  type AutoResizeData,
  isOpenProposal,
  prunedProposals,
  readAutoResizeData
} from '@helper-lambdas/databaseResize/contract';
import { withOperationFinished } from '@helper-lambdas/stage-runtime/stage-state';
import { CliError } from '@utils/errors';
import type { StageReconciler } from '../reconcile';

/**
 * Before every deploy, rollback, `dev` update and delete: what `autoResize` changed needs no bringing back, because a
 * move ends on a size the database can run on. A move that is half-way is the resize steps' business, as for a person's
 * resize: the deploy finishes it (`--database-resize short-pause`, or it asks), and a rollback or a delete refuses
 * (`refuseOverUnfinishedResize`), so CloudFormation never changes a database in the middle of a move. Both run around
 * this reconciler. The reconcile itself moves the stage's generation, so the run that was moving the database stops at
 * its next step; the stage check starts another that continues from what AWS shows once the operation is over.
 *
 * Here: proposals are kept across a deploy (the check voids the ones whose plan no longer holds), and ended when the
 * feature goes away. An operation left recorded by a move a person finished with `stacktape database resize --finish`
 * is cleared.
 */
export const autoResizeReconciler: StageReconciler = {
  feature: 'database-resize',
  timeoutMs: 60_000,
  reconcile: async ({ operation, removingFeature, state, updateState, info }) => {
    const data = readAutoResizeData(state?.data);
    if (!data) {
      throw new CliError({
        category: 'STACK',
        code: 'STAGE_FEATURE_NEEDS_NEWER_STACKTAPE',
        message: `A newer version of Stacktape wrote the state of autoResize in this stage, so this ${operation} stopped before it changed anything.`,
        hints: ['Run the command with the Stacktape version that last deployed this stage, or a newer one.']
      });
    }
    const running = data.proposals.filter(({ state: proposalState }) => proposalState === 'running');
    for (const proposal of running) {
      info(
        `autoResize was moving ${proposal.resourceName} from ${proposal.fromClass} to ${proposal.toClass} (started ${proposal.startedAt?.slice(0, 16).replace('T', ' ')} UTC). The steps that are left run in this ${operation} where it can finish them; otherwise the ${operation} stops and Stacktape continues the move within minutes after it.`
      );
    }
    const waiting = data.proposals.filter(({ state: proposalState }) => proposalState === 'proposed');
    if (removingFeature) {
      if (!waiting.length && !Object.values(data.databases).some(({ watch }) => watch)) return;
      if (waiting.length) {
        info(
          `autoResize is turned off: ${waiting.length === 1 ? 'the proposed move' : `${waiting.length} proposed moves`} of ${[...new Set(waiting.map(({ resourceName }) => resourceName))].join(', ')} will not happen.`
        );
      }
      // The feature's state is removed after the operation; until then nothing may act on what it proposed.
      await updateState((current) => {
        const next = readAutoResizeData(current?.data);
        if (!next) return undefined;
        const at = new Date().toISOString();
        for (const proposal of next.proposals.filter(({ state: proposalState }) => proposalState === 'proposed')) {
          Object.assign(proposal, {
            state: 'ended',
            endedAt: at,
            endedBy: 'feature-off',
            note: 'autoResize was turned off for this stage.',
            awaiting: null
          });
        }
        for (const track of Object.values(next.databases)) delete track.watch;
        return { ...(current ?? { phase: 'idle' }), data: dataOf(next) };
      });
      return;
    }
    // An operation that no running move carries any more: a move a person finished with `database resize --finish`, or
    // the cleanup of a kept instance, which the check starts again. What AWS shows is what the next run reads.
    const operationInFlight = state?.operation;
    if (
      operationInFlight &&
      !running.some(({ proposalId }) => operationInFlight.id === `move-${proposalId}`.slice(0, 120))
    ) {
      await updateState((current) =>
        current?.operation?.id === operationInFlight.id
          ? withOperationFinished(current, { phase: current.phase === 'resizing' ? 'idle' : current.phase })
          : undefined
      );
    }
    for (const proposal of waiting.filter(isOpenProposal)) {
      if (proposal.approval === 'pending') {
        info(
          `autoResize proposes moving ${proposal.resourceName} from ${proposal.fromClass} to ${proposal.toClass} at ${proposal.dueAt.slice(0, 16).replace('T', ' ')} UTC. It waits for approval: \`stacktape database approve ${proposal.proposalId}\`.`
        );
      }
    }
  }
};

const dataOf = (data: AutoResizeData) =>
  ({ ...data, proposals: prunedProposals(data.proposals) }) as unknown as Record<string, unknown>;
