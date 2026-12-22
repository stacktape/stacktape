import type { CSSProperties, ReactNode } from 'react';
import { BiErrorCircle, BiInfoCircle } from 'react-icons/bi';
import { UnfinishedSignUp, type AccountActions } from '../../components/AccountBox';
import { WithCode } from '../../components/FailureExplanation';
import { InfoTip } from '../../components/InfoTip';
import { groupedAccount } from '../../components/TargetFacts';
import { resourcesOf } from '../../config-resources';
import { cli, stackCommand } from '../../deploy-commands';
import { clock, type DeployModel } from '../../deploy-model';
import type { WizardState } from '../../session';
import { scanActivity } from '../../workspace/scan-activity';
import { aftermathOf, cloudFormationUrl, preparedText, type Aftermath } from './aftermath';
import { DeployActivity } from './DeployActivity';
import { StatusMark, type RunContext } from './DeploySteps';
import { failureReason } from './failure';
import { currentStep, stepNote, stepShare, type StepView } from './deploy-view';
import { isRollingBack } from './run-state';
import { waitNoun } from './aws-types';
import { agentNameOf, capitalize, CodeNames, LabelledCommand, stackNameOf, stackTarget, StackLink } from './target';

/**
 * The right side of the Deploying screen: what is happening now and how long it takes, then every step of it, with
 * the log one tab away.
 */
export function DeployPanel({
  state,
  model,
  context,
  steps,
  update,
  now,
  isStopped,
  isRechecking,
  onRecheck,
  onSignIn
}: Pick<AccountActions, 'onRecheck' | 'onSignIn'> & {
  state: WizardState;
  model: DeployModel;
  context: RunContext;
  steps: readonly StepView[];
  update: boolean;
  now: number;
  /** `stacktape init` has ended: nothing here moves any more. */
  isStopped: boolean;
  isRechecking: boolean;
}) {
  const deployment = state.deployment!;
  const firstEvent = deployment.events[0];
  const startedAt =
    deployment.startedAt ??
    (typeof firstEvent === 'object' && firstEvent !== null && 'ts' in firstEvent && typeof firstEvent.ts === 'string'
      ? firstEvent.ts
      : undefined);
  const elapsed = startedAt === undefined ? undefined : Math.max(0, now - Date.parse(startedAt));
  const repairing = deployment.status === 'repairing';
  const rollingBack = isRollingBack(model);
  const fix = deployment.repairs?.findLast((repair) => repair.applied);
  const aftermath = aftermathOf(deployment, model, update);

  return (
    <aside aria-label="Deploy progress" className="w-card w-run-side r-side">
      <div
        {...(isStopped ? { 'aria-live': 'polite' as const } : {})}
        className={`w-run-now${rollingBack && !isStopped ? ' is-failed' : ''}`}
      >
        {isStopped ? (
          <>
            <p className="w-run-op">
              {aftermath === 'nothing'
                ? `Deploy stopped${elapsed === undefined ? '' : ` after ${clock(elapsed)}`}`
                : aftermath === 'live'
                  ? 'Your app is deployed, but a final step stopped'
                  : 'Stopped watching the deploy'}
            </p>
            <StoppedDeploy aftermath={aftermath} model={model} state={state} update={update} />
          </>
        ) : repairing ? (
          <RepairSteps model={model} state={state} />
        ) : (
          <>
            {deployment.repairs !== undefined && deployment.repairs.length > 0 && (
              <p className="r-attempt">
                Attempt {deployment.repairs.length + 1}
                {fix !== undefined && (
                  <>
                    {' '}
                    · {capitalize(agentNameOf(state) ?? 'the coding agent')} updated{' '}
                    <CodeNames names={fix.changedResources ?? [stackTarget(state).configPath]} />
                  </>
                )}
              </p>
            )}
            <DeployMeter
              elapsed={elapsed}
              model={model}
              now={now}
              region={deployment.region}
              rollingBack={rollingBack}
              stackName={stackNameOf(state)}
              steps={steps}
            />
            {deployment.connection?.status === 'failed' && (
              <output className="w-run-notice">
                <BiErrorCircle aria-hidden size={15} />
                <span>
                  Couldn't connect AWS account {groupedAccount(deployment.connection.accountId)} to Stacktape. Your
                  deploy is still running without a Console connection, and you can connect later.
                </span>
              </output>
            )}
          </>
        )}
        {!isStopped && (
          <UnfinishedSignUp isRechecking={isRechecking} onRecheck={onRecheck} onSignIn={onSignIn} state={state} />
        )}
      </div>
      <DeployActivity
        context={context}
        failed={repairing}
        initialView={repairing ? 'log' : 'steps'}
        key={repairing ? 'repairing' : 'deploying'}
        live={!isStopped && !repairing}
        model={model}
      />
      {!isStopped && (
        <p className="w-run-tab">
          <BiInfoCircle aria-hidden size={14} />
          <span>
            You can close this tab. Keep <span className="w-code">{cli('init')}</span> running in your terminal until
            the deploy {/* After the line's last word, where every help mark is, and never on a line of its own. */}
            <span className="w-keep">
              finishes.
              <InfoTip about="stopping the deploy" size="small">
                Ctrl+C only stops the deploy before AWS starts creating resources. After that, AWS finishes or undoes
                the deploy on its own.
              </InfoTip>
            </span>
          </span>
        </p>
      )}
    </aside>
  );
}

/**
 * How far the deploy is and how long it takes, the first thing in the panel: the step it is on, the time since it
 * started, a bar with one segment per step filled by what the step really counted, and what the step waits for.
 */
function DeployMeter({
  steps,
  model,
  elapsed,
  now,
  rollingBack,
  stackName,
  region
}: {
  steps: readonly StepView[];
  model: DeployModel;
  elapsed: number | undefined;
  now: number;
  rollingBack: boolean;
  stackName: string;
  region: string;
}) {
  const step = currentStep(steps);
  const position = step === undefined ? 1 : steps.indexOf(step) + 1;
  const label = step?.phase.label ?? steps[0]?.phase.label ?? 'Getting ready';
  const note = stepNote(step, model, now, rollingBack);
  const shares = steps.map((each) => stepShare(each, each === step ? note.wait : undefined, now));
  const value = shares.reduce((sum, share) => sum + share, 0);
  // One bar, a segment per step: the segments are drawn, the progress element says the same to a screen reader.
  const meter = (
    <div className="r-meter">
      <progress
        aria-label="Deploy progress"
        aria-valuetext={`Step ${position} of ${steps.length}`}
        className="stp-ui-visually-hidden"
        max={steps.length}
        value={Math.round(value * 10) / 10}
      />
      {steps.map((each, index) => (
        <span
          aria-hidden
          className={`r-meter-step is-${each.phase.status}`}
          key={each.phase.id}
          style={{ '--share': `${Math.round((shares[index] ?? 0) * 1000) / 10}%` } as CSSProperties}
        />
      ))}
    </div>
  );
  const late =
    note.late !== undefined ? (
      <>
        The {waitNoun(note.late.type).toLowerCase()} is taking longer than usual.{' '}
        <a className="wizard-link" href={cloudFormationUrl(stackName, region)} rel="noreferrer" target="_blank">
          Check progress in AWS CloudFormation
        </a>
      </>
    ) : undefined;
  return (
    <div className="r-head">
      <div className="r-head-top">
        <p aria-live="polite" className="r-head-label">
          {label}
        </p>
        <p className="r-head-clock">{elapsed === undefined ? '0:00' : clock(elapsed)}</p>
      </div>
      {!rollingBack && meter}
      <div className="r-head-foot">
        <p className="r-head-detail">
          {late ?? (
            <>
              {note.count !== undefined && <span className="r-head-count">{note.count}</span>}
              {note.detail !== undefined && <span>{note.detail}</span>}
            </>
          )}
        </p>
        <p className="r-head-step">
          Step {position} of {steps.length}
        </p>
      </div>
    </div>
  );
}

/** The agent fixing a failed attempt, as three steps: what failed, the fix, and deploying it. */
function RepairSteps({ state, model }: { state: WizardState; model: DeployModel }) {
  const deployment = state.deployment!;
  const agentName = capitalize(agentNameOf(state) ?? 'the coding agent');
  const isFixed = deployment.repairStep === 'waiting';
  const attempt = (deployment.repairs?.length ?? 0) + (isFixed ? 0 : 1);
  const changed = deployment.repairs?.at(-1)?.changedResources ?? [stackTarget(state).configPath];
  const failed = model.notices.findLast((notice) => notice.level === 'error')?.message;
  const lastTool = state.timeline.findLast((entry) => entry.kind === 'tool');
  const activity = lastTool === undefined ? undefined : scanActivity(lastTool.label);
  const lookingAt = activity && capitalize(`${activity.text.replace(/^is /, '')} ${activity.subject ?? ''}`.trim());
  const steps: Array<{ status: 'failed' | 'running' | 'done' | 'pending'; label: ReactNode; detail?: ReactNode }> = [
    {
      status: 'failed',
      label: attempt === 1 ? 'First deploy attempt failed' : `Deploy attempt ${attempt} failed`,
      detail: <WithCode text={failureReason(deployment.outcome?.message ?? failed ?? '', resourcesOf(state))} />
    },
    isFixed
      ? {
          status: 'done',
          label: (
            <>
              {agentName} updated <CodeNames names={changed} />
            </>
          )
        }
      : { status: 'running', label: `${agentName} is looking for a config fix`, detail: lookingAt },
    isFixed
      ? {
          status: 'running',
          label: 'Waiting to deploy again',
          detail: 'AWS is clearing the failed attempt first. This can take a few minutes.'
        }
      : { status: 'pending', label: 'Deploy again' }
  ];
  return (
    <ol aria-label="Fixing the deploy" className="r-repair">
      {steps.map((step) => (
        <li className={`is-${step.status}`} key={step.status}>
          <StatusMark status={step.status} />
          <span>
            <span className="r-repair-label">{step.label}</span>
            {step.detail !== undefined && <span className="r-repair-detail">{step.detail}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

/**
 * `stacktape init` ended while its deploy ran. Before CloudFormation started that ends the deploy; after it, AWS goes
 * on by itself, finishing or undoing it, and the page can only say where to look and what to run.
 */
function StoppedDeploy({
  state,
  model,
  aftermath,
  update
}: {
  state: WizardState;
  model: DeployModel;
  aftermath: Aftermath;
  update: boolean;
}) {
  const target = stackTarget(state);
  const onAws = aftermath !== 'nothing';
  return (
    <>
      <p className="r-stopped-text">
        {aftermath === 'live' ? (
          'Your app is running on AWS, and AWS is billing for it.'
        ) : onAws ? (
          <>
            AWS may still be deploying or rolling back <span className="w-code">{stackNameOf(state)}</span>. It bills
            anything it created. The wizard can't track progress anymore.
          </>
        ) : (
          <>
            {update
              ? `${target.stage} is still running your previous version.`
              : "AWS hadn't started creating your app."}{' '}
            {preparedText(state, model)}
          </>
        )}
      </p>
      {onAws && (
        <div className="r-stopped-link">
          <StackLink state={state}>
            {aftermath === 'live' ? 'View stack in AWS console' : 'View progress in AWS console'}
          </StackLink>
        </div>
      )}
      <LabelledCommand
        command={stackCommand('deploy', target)}
        copyLabel="Copy deploy command"
        label={
          onAws && aftermath !== 'live' ? 'Deploy again once AWS finishes:' : 'Deploy again from your project folder:'
        }
      />
      {onAws && !update && (
        <LabelledCommand
          command={stackCommand('delete', target)}
          copyLabel="Copy delete command"
          label="Or delete the stack from AWS:"
        />
      )}
    </>
  );
}
