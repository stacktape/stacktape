import { useMemo } from 'react';
import { groupedAccount, TargetFacts } from '../components/TargetFacts';
import { resourcesOf } from '../config-resources';
import { cli } from '../deploy-commands';
import type { DeployModel } from '../deploy-model';
import type { AccessKey, SignInRequest, WizardState } from '../session';
import { DeployPanel } from './run/DeployPanel';
import { addressLabels, pendingMigration } from './run/live';
import { LivePanel } from './run/LivePanel';
import { RunParts } from './run/RunParts';
import { deploySteps } from './run/deploy-view';
import { isRollingBack, isUpdate, partStatuses, type PartStatus } from './run/run-state';
import { useNow } from './run/use-now';
import './run/run.css';

/**
 * A deploy from its start to the live app: one screen, so the picture of the app stays in place while it fills in and
 * is still there, finished, when the app is live. Only the headline across the top and the panel beside the picture
 * change; the picture and the panel start on one line under the headline.
 */
export function RunStep({
  state,
  model,
  isStopped,
  busy,
  onPipeline,
  onPipelineAccess,
  onConnectCodingAgent,
  onRecheck,
  onSignIn,
  onConnectConsole
}: {
  state: WizardState;
  model: DeployModel;
  /** `stacktape init` has ended, so nothing on the page can be started and a deploy is no longer watched. */
  isStopped: boolean;
  busy: string | undefined;
  onPipeline: (stage: string, region: string) => void;
  onPipelineAccess: (newKey: boolean) => Promise<AccessKey | undefined>;
  onConnectCodingAgent: () => void;
  onRecheck: () => void;
  onSignIn: (request: SignInRequest) => Promise<WizardState>;
  onConnectConsole: () => Promise<WizardState | undefined>;
}) {
  const deployment = state.deployment!;
  const isLive = deployment.status === 'succeeded';
  const resources = resourcesOf(state);
  const names = Object.keys(resources);
  const update = isUpdate(state, model);
  const context = { resources, services: state.facts?.services ?? [], isUpdate: update };
  const now = useNow(!isLive && !isStopped);
  const isFailing = deployment.status === 'repairing' || isRollingBack(model);

  const stopped = isLive
    ? ('succeeded' as const)
    : deployment.status === 'running' && !isStopped
      ? undefined
      : ('failed' as const);
  const steps = useMemo(
    () => deploySteps(model, { resources, update, ...(stopped === undefined ? {} : { stopped }) }),
    [model, resources, update, stopped]
  );
  // The first attempt's stack goes while the agent looks for the cause, whether or not AWS has reported that yet.
  const seen = partStatuses(steps, resources, deployment.status, update, model);
  const statuses: Record<string, PartStatus> =
    deployment.status === 'repairing' && !update
      ? Object.fromEntries(names.map((name) => [name, seen[name] === 'waiting' ? 'waiting' : 'removed']))
      : seen;
  // How far the deploy is, the panel says once, beside it; the picture only says what each part is doing.
  const caption = isLive
    ? undefined
    : isStopped
      ? 'Last known status'
      : isFailing
        ? 'This deploy failed'
        : update
          ? 'Your app keeps running'
          : undefined;
  const identity = state.awsIdentity;

  return (
    <div
      className={['w-workspace w-run r-run w-enter', isLive ? 'is-live' : '', isStopped ? 'is-stopped' : '']
        .filter((name) => name !== '')
        .join(' ')}
      data-deploy-phase={isLive ? undefined : model.current?.id}
    >
      <header className={`w-run-head${isLive ? ' is-done' : ''}`}>
        {/* The mark of a finished step in the header, as large as the head: done reads from across the room. */}
        {isLive && (
          <svg aria-hidden className="r-done-mark" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="12" />
            <path d="M6.6 12.5l3.7 3.7 7.2-7.8" pathLength={1} />
          </svg>
        )}
        {isLive ? (
          <LiveTitle state={state} update={update} />
        ) : (
          <h1 className="w-title">
            {isStopped
              ? `${cli('init')} stopped`
              : deployment.status === 'repairing'
                ? deployment.repairStep === 'waiting'
                  ? 'Deploying again'
                  : 'Checking why it failed'
                : isRollingBack(model)
                  ? `Deploy to ${deployment.stage} failed`
                  : `${update ? 'Updating' : 'Deploying to'} ${deployment.stage}`}
          </h1>
        )}
        <TargetFacts
          className="w-lede"
          facts={[
            identity?.available === true && { label: 'AWS account', value: groupedAccount(identity.accountId) },
            { label: 'Region', value: deployment.region },
            { label: 'Stage', value: deployment.stage }
          ]}
        />
      </header>
      <div className="w-pane">
        <RunParts
          caption={caption}
          isLive={isLive}
          resources={resources}
          services={context.services}
          statuses={statuses}
        />
      </div>
      {isLive ? (
        <LivePanel
          busy={busy}
          context={context}
          isStopped={isStopped}
          model={model}
          onConnectCodingAgent={onConnectCodingAgent}
          onConnectConsole={onConnectConsole}
          onPipeline={onPipeline}
          onPipelineAccess={onPipelineAccess}
          onRecheck={onRecheck}
          onSignIn={onSignIn}
          state={state}
          update={update}
        />
      ) : (
        <DeployPanel
          context={context}
          isRechecking={busy === 'recheck'}
          isStopped={isStopped}
          model={model}
          now={now}
          onRecheck={onRecheck}
          onSignIn={onSignIn}
          state={state}
          steps={steps}
          update={update}
        />
      )}
    </div>
  );
}

/** "Your app is live", its last word printed on a strip of the logo's tape. */
function LiveTitle({ state, update }: { state: WizardState; update: boolean }) {
  const hasAddress = addressLabels(state.deployment!.urls ?? [], resourcesOf(state)).length > 0;
  const subject = hasAddress ? 'Your app is' : `${state.projectName} is`;
  // A database without its tables is no working app yet, so it is not called live.
  const word = !hasAddress || pendingMigration(state) !== undefined ? 'deployed' : update ? 'updated' : 'live';
  return (
    <h1 className="w-title r-live-title">
      {subject} <span className="r-live-word">{word}</span>
    </h1>
  );
}
