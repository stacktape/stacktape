import { configManager } from '@domain-services/config-manager';
import {
  mayStopWithoutPerson,
  readSpendData,
  type SpendProtectionSettings,
  type SpendStop
} from '@helper-lambdas/spendStop/contract';
import { createLeverClients, type LeverClients, restoreStop } from '@helper-lambdas/spendStop/levers';
import { LEVER_DESCRIPTIONS } from '@helper-lambdas/stageCheck/checks/spend/decide';
import { withOperationFinished } from '@helper-lambdas/stage-runtime/stage-state';
import type { StageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { createFetchHandler } from 'src/aws/fetch-handler';
import type { StageReconciler, StageReconcilerContext } from '../reconcile';

/**
 * Spend protection's reconciler. Before a deploy, a rollback, a `dev` update or a delete:
 *
 * - It says what is stopped by spend protection, and keeps the stop. A deploy that does not change the stopped resource
 *   leaves it stopped; one that changes or replaces it ends the stop (the next check notices and records it).
 * - It ends a stop and restores exactly what was there when the stop is no longer allowed: the feature is turned off,
 *   the new config says `stop: never`, the stage is now production and the stop was taken without a person, the stop
 *   has expired, or a run died half-way through it.
 * - It records the deploy, so the check holds stops off for a while after it and alerts can name it.
 */

const MAX_DEPLOYS_KEPT = 5;

const leverClients = (): LeverClients =>
  createLeverClients({
    region: awsSdkManager.region,
    credentials: awsSdkManager.credentialsProvider,
    requestHandler: createFetchHandler()
  } as Parameters<typeof createLeverClients>[0]);

/** Why an active stop must end now, or `undefined` to keep it. */
export const reasonToEndStop = ({
  stop,
  removingFeature,
  newSettings,
  now,
  halfDone
}: {
  stop: SpendStop;
  removingFeature: boolean;
  /** The settings after a deploy or `dev` update. `undefined` for a rollback, which restores settings it cannot read here. */
  newSettings: StageSettingsRecord | undefined;
  now: number;
  halfDone: boolean;
}): { reason: string; endedBy: NonNullable<SpendStop['endedBy']> } | undefined => {
  if (removingFeature) return { reason: 'spend protection is turned off for this stage', endedBy: 'feature-off' };
  if (halfDone) return { reason: 'the run that started it did not finish', endedBy: 'deploy' };
  if (Date.parse(stop.expiresAt ?? '') <= now) return { reason: 'it has expired', endedBy: 'expiry' };
  const spend = newSettings?.features['spend-stop'] as SpendProtectionSettings | undefined;
  if (!newSettings || !spend) return undefined;
  if (spend.stop === 'never') return { reason: 'the config now says `stop: never`', endedBy: 'deploy' };
  if (
    !stop.approvedAt &&
    !mayStopWithoutPerson({
      lever: stop.lever,
      stop: spend.stop,
      positivelyNonProduction: newSettings.stageType.positivelyNonProduction
    })
  ) {
    return { reason: 'it was taken without a person, and the new settings ask before stopping', endedBy: 'stage-type' };
  }
  return undefined;
};

export const reconcileSpendProtection = async (
  { operation, removingFeature, settings, state, updateState, info, stack, signal }: StageReconcilerContext,
  {
    clients = leverClients,
    newSettings = operation === 'deploy' || operation === 'dev' ? configManager.stageSettings : undefined,
    now = Date.now()
  }: { clients?: () => LeverClients; newSettings?: StageSettingsRecord; now?: number } = {}
) => {
  const data = readSpendData(state?.data);
  if (!data) {
    info('Spend protection: the stage records a newer version of its data. Update Stacktape to manage its stops.');
    return;
  }
  const stageName = settings?.stack.stage ?? stack.stackName;
  const halfDoneId = state?.operation?.kind === 'stop' ? state.operation.id.replace(/^stop-/, '') : undefined;
  const ended: { stopId: string; reason: string; endedBy: NonNullable<SpendStop['endedBy']> }[] = [];

  for (const stop of data.stops) {
    const halfDone = stop.stopId === halfDoneId && stop.state === 'proposed' && Boolean(stop.before);
    if ((stop.state !== 'active' && !halfDone) || !stop.before) continue;
    const end = reasonToEndStop({ stop, removingFeature, newSettings, now, halfDone });
    if (!end) {
      info(
        `Spend protection stopped ${stop.resourceName} at ${stop.startedAt?.slice(0, 16).replace('T', ' ')} UTC: it would ${LEVER_DESCRIPTIONS[stop.lever]}. The ${operation} keeps the stop unless it changes ${stop.resourceName} itself. The stop ends by itself at ${stop.expiresAt?.slice(0, 16).replace('T', ' ')} UTC; end it now with \`stacktape spend undo ${stop.stopId} --stage ${stageName}\`.`
      );
      continue;
    }
    // A delete removes the resources with their stop.
    if (operation !== 'delete') {
      info(
        `Spend protection: ending the stop of ${stop.resourceName} and restoring what was there, because ${end.reason}.`
      );
      await restoreStop(stop.before, clients(), { signal: () => signal });
    }
    ended.push({ stopId: stop.stopId, ...end });
  }
  for (const stop of data.stops) {
    if (stop.state === 'proposed' && !ended.some(({ stopId }) => stopId === stop.stopId)) {
      info(
        `Spend protection: a stop of ${stop.resourceName} waits for approval. See it with \`stacktape spend list --stage ${stageName}\`.`
      );
    }
  }

  const at = new Date(now).toISOString();
  await updateState((current) => {
    const next = readSpendData(current?.data);
    if (!next) return undefined;
    for (const { stopId, reason, endedBy } of ended) {
      const stop = next.stops.find((candidate) => candidate.stopId === stopId);
      if (!stop) continue;
      Object.assign(stop, {
        state: 'released',
        endedAt: at,
        endedBy,
        note: `Ended before a ${operation} because ${reason}.`
      });
    }
    if (operation !== 'delete') next.deploys = [{ at, operation }, ...next.deploys].slice(0, MAX_DEPLOYS_KEPT);
    const phase = next.stops.some(({ state: stopState }) => stopState === 'active') ? 'stopped' : 'watching';
    const base = { ...current, phase, data: next as unknown as Record<string, unknown> };
    // A run that died left its operation behind; what it changed is restored above.
    return current?.operation ? withOperationFinished(base, { phase }) : base;
  });
};

export const spendProtectionReconciler: StageReconciler = {
  feature: 'spend-stop',
  reconcile: (context) => reconcileSpendProtection(context)
};
