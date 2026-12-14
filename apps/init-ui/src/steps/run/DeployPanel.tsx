import type { ReactNode } from 'react';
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
import { aftermathOf, cloudFormationUrl, preparedText, reachedAws, type Aftermath } from './aftermath';
import { DeployActivity } from './DeployActivity';
import { StatusMark, type RunContext } from './DeploySteps';
import { failedPartOf, failureReason } from './failure';
import { activeOperation, deployPercent, isRollingBack, usualTime, type PartStatus } from './run-state';
import { agentNameOf, capitalize, CodeNames, LabelledCommand, stackNameOf, stackTarget, StackLink } from './target';

/**
 * The right side of the Deploying screen: what is happening now and how long it takes, then every step of it, with
 * the log one tab away.
 */
export function DeployPanel({
  state,
  model,
  context,
  statuses,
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
  statuses: Readonly<Record<string, PartStatus>>;
  update: boolean;
  now: number;
  /** `stacktape init` has ended: nothing here moves any more. */
  isStopped: boolean;
  isRechecking: boolean;
}) {
  const deployment = state.deployment!;
  const { resources, services } = context;
  const startedAt = deployment.startedAt ?? (deployment.events[0] as { ts?: string } | undefined)?.ts;
  const elapsed = startedAt === undefined ? undefined : Math.max(0, now - Date.parse(startedAt));
  const repairing = deployment.status === 'repairing';
  const rollingBack = isRollingBack(model);
  const usual = usualTime(
    resources,
    update,
    Object.values(resources).some((resource) => resource.properties.releaseCommand !== undefined)
  );
  const isLate = elapsed !== undefined && elapsed > usual.overMinutes * 60_000;
  const fix = deployment.repairs?.findLast((repair) => repair.applied);
  const aftermath = aftermathOf(deployment, model, update);
  const operation = activeOperation({ model, resources, statuses, services, update });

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
            {/* Room for two lines of title: it changes every few seconds, and what is under it stays put. */}
            <div className="w-run-what">
              <p aria-live="polite" className="w-run-op" title={operation.title}>
                {operation.title}
              </p>
              <p className="w-run-op-detail" title={isLate ? undefined : operation.detail}>
                {isLate && reachedAws(model) ? (
                  <a
                    className="wizard-link"
                    href={cloudFormationUrl(stackNameOf(state), deployment.region)}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Check progress in AWS CloudFormation
                  </a>
                ) : (
                  operation.detail
                )}
              </p>
            </div>
            <p className={`w-run-time${isLate && !rollingBack ? ' is-late' : ''}`}>
              <strong>{elapsed === undefined ? '—' : clock(elapsed)}</strong>
              {rollingBack
                ? ''
                : isLate
                  ? `This usually takes ${usual.words}. AWS is still working.`
                  : `Usually ${usual.words}`}
            </p>
            {!rollingBack && (
              <progress
                aria-label="Deploy progress"
                className="w-run-meter"
                max={100}
                value={Math.max(2, deployPercent(model, resources, now, update))}
              />
            )}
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
        failedPart={failedPartOf(deployment.outcome?.message ?? '', resources)}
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
