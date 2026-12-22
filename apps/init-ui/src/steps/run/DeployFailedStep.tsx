import { Alert } from '@stacktape/ui-react/alert';
import { Button, ButtonLink } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { CopyButton } from '@stacktape/ui-react/copy-button';
import { Tooltip } from '@stacktape/ui-react/tooltip';
import { LinkButton } from '@stacktape/ui-react/link-button';
import { useMemo, useState, type ReactNode } from 'react';
import { BiChevronRight, BiLinkExternal } from 'react-icons/bi';
import { AccountBox, type AccountActions } from '../../components/AccountBox';
import { Expand } from '../../components/Expand';
import { WithCode } from '../../components/FailureExplanation';
import { resourcesOf } from '../../config-resources';
import { scriptCommand, stackCommand } from '../../deploy-commands';
import { CONNECT_PHASE, spokenDuration, type DeployModel } from '../../deploy-model';
import type { AwsSignInAction, PriceEstimate, WizardState } from '../../session';
import { estimateOf } from '../review-costs';
import { aftermathOf, preparedText, wasInterrupted, type Aftermath } from './aftermath';
import { DeployActivity } from './DeployActivity';
import { StatusMark } from './DeploySteps';
import {
  changeExcerpt,
  configExcerpt,
  errorLines,
  explainDeployFailure,
  failedPartOf,
  failureStory,
  fixPrompt,
  writtenConfig,
  type ConfigLine
} from './failure';
import { SignIn } from '../deploy/AwsConnect';
import { addressLabels } from './live';
import { isUpdate } from './run-state';
import { agentNameOf, capitalize, CodeNames, LabelledCommand, stackTarget, StackLink } from './target';

type Deployment = NonNullable<WizardState['deployment']>;

/** Failures of the account, the network or this machine, which no change to the code fixes. */
const OUTSIDE_FAILURES = new Set([
  'aws-credentials-expired',
  'aws-access-denied',
  'aws-quota',
  'docker-hub-rate-limit',
  'docker-not-running'
]);

const FAILURE_TITLES: Readonly<Record<string, string>> = {
  'docker-not-running': "Docker isn't running",
  'aws-credentials-expired': 'Your AWS sign-in expired',
  'aws-access-denied': 'AWS denied permission',
  'aws-quota': 'Your AWS account hit a limit',
  'container-out-of-memory': 'Your app ran out of memory',
  'health-check-failed': 'Your app failed its health check',
  'container-health-check-failed': 'Your app failed its health check',
  'module-not-found': 'Your app is missing a file or package',
  'lambda-package-too-large': 'A function is too large for AWS',
  'docker-hub-rate-limit': 'Docker Hub blocked the download'
};

/** The script that failed after the deploy was done, as the file names it. */
const failedHookOf = (deployment: Deployment): string | undefined =>
  /afterDeploy hook (\S+) failed/i.exec(deployment.outcome?.message ?? '')?.[1];

/** What stopped, as the page's title. */
const failedTitle = (deployment: Deployment, model: DeployModel, aftermath: Aftermath, cause: string | undefined) => {
  if (wasInterrupted(deployment)) return 'The deploy was stopped';
  if (aftermath === 'live') {
    const hook = failedHookOf(deployment);
    return `Your app is deployed, but ${hook === undefined ? 'a final step' : `\`${hook}\``} failed`;
  }
  if (cause !== undefined && FAILURE_TITLES[cause] !== undefined) return FAILURE_TITLES[cause];
  // Connecting the AWS account never fails the deploy.
  const failed = model.phases.find((phase) => phase.status === 'failed' && phase.id !== CONNECT_PHASE)?.id;
  if (failed === 'BUILD_AND_PACKAGE') return 'The build failed';
  if (failed === 'UPLOAD') return 'The upload to AWS failed';
  return `The deploy to ${deployment.stage} failed`;
};

type Rollback = NonNullable<Deployment['rollback']>;

/**
 * What AWS has done with the failed attempt, as far as `stacktape init` saw. Once it has ended nothing looks any more,
 * so a rollback that was still running then may be over by now.
 */
const rollbackOf = (deployment: Deployment, aftermath: Aftermath, isStopped: boolean): Rollback | undefined =>
  (aftermath !== 'removed' && aftermath !== 'restored') || (deployment.rollback === 'running' && isStopped)
    ? undefined
    : deployment.rollback;

const ROLLBACK_MARK = { running: 'running', done: 'done', failed: 'failed' } as const;

/** What the failed deploy leaves on AWS, and whether that costs anything. */
const aftermathText = (
  aftermath: Aftermath,
  state: WizardState,
  model: DeployModel,
  update: boolean,
  rollback: Rollback | undefined
): string => {
  const { stage } = state.deployment!;
  const prepared = preparedText(state, model);
  const withPrepared = (text: string) => (prepared === undefined ? text : `${text} ${prepared}`);
  switch (aftermath) {
    case 'nothing':
      return withPrepared(
        update ? `${stage} is still running the previous version.` : "AWS hadn't started creating your app."
      );
    case 'removed':
      if (rollback === 'done') return withPrepared("AWS deleted the resources it created. They're no longer billed.");
      if (rollback === 'failed') {
        return withPrepared("AWS couldn't delete everything it created. What's left is still billed.");
      }
      return withPrepared("AWS is deleting the resources it created. They're billed until it finishes.");
    case 'restored':
      if (rollback === 'done') return `AWS restored ${stage} to the previous version. Your app is still running.`;
      if (rollback === 'failed') {
        return `AWS couldn't restore ${stage} to the previous version. Check the stack before deploying again.`;
      }
      return `AWS is restoring ${stage} to the previous version. Your app is still running.`;
    case 'kept':
      return `AWS didn't roll back the ${stage} stack. Resources it already updated stay on the new version.`;
    case 'live':
      return 'Your app is running on AWS and being billed. Only the failed step needs to run again.';
    case 'unknown':
      return 'AWS may still be deploying or undoing changes, and it bills what it created. Check the stack before deploying again.';
  }
};

/**
 * The deploy stopped: what is on AWS now, what went wrong, the fix for this project, and the way to try again. The
 * full error and the log come last.
 */
export function DeployFailedStep({
  state,
  model,
  busy,
  isStopped,
  onDeployAgain,
  onAwsSignIn,
  onBackToDeploy,
  onBackToFile,
  accountActions
}: {
  state: WizardState;
  model: DeployModel;
  busy: string | undefined;
  /** `stacktape init` has ended, so the next deploy starts from the terminal. */
  isStopped: boolean;
  onDeployAgain: () => void;
  /** Signs in to AWS again with the profile the deploy used, for a browser or SSO session that expired. */
  onAwsSignIn: (action: AwsSignInAction) => void;
  onBackToDeploy: () => void;
  /** Opens the configuration at a line of it. */
  onBackToFile: (line: number) => void;
  accountActions: AccountActions;
}) {
  const deployment = state.deployment!;
  const message = deployment.outcome?.message ?? '';
  const resources = resourcesOf(state);
  const target = stackTarget(state);
  const { configPath } = target;
  const story = useMemo(
    () => failureStory(message, resources, configPath, state),
    [message, resources, configPath, state]
  );
  const explained = useMemo(() => explainDeployFailure(message), [message]);
  const update = isUpdate(state, model);
  const aftermath = aftermathOf(deployment, model, update);
  const rollback = rollbackOf(deployment, aftermath, isStopped);
  // "The deployment finished, but …" is the title already.
  const lines = errorLines(message).filter(
    (line) => aftermath !== 'live' || !line.startsWith('The deployment finished')
  );
  const interrupted = wasInterrupted(deployment);
  const isAboutCode = !interrupted && !explained.some(({ id }) => OUTSIDE_FAILURES.has(id));
  const repairs = deployment.repairs ?? [];
  const triedOn = [...new Set(repairs.flatMap((repair) => repair.changedResources ?? []))];
  const agent = agentNameOf(state);
  const agentName = agent ?? 'your coding agent';
  /** How many times it was deployed again with what the agent changed. */
  const retries = repairs.filter((repair) => repair.applied && repair.needsApproval !== true).length;
  const hook = aftermath === 'live' ? failedHookOf(deployment) : undefined;
  /** What the agent changed in the file to fix it, waiting for this screen's Deploy again. */
  const agentFix = repairs.at(-1)?.needsApproval === true ? repairs.at(-1) : undefined;
  const isWaitingOnYou = isAboutCode && agentFix === undefined;
  /** The lines of the file the fix is about. */
  const excerpt = configExcerpt(
    writtenConfig(state),
    story === undefined ? [failedPartOf(message, resources)] : [story.variable, story.part]
  );
  const changedAt = agentFix?.changes?.[0]?.line;
  const address = addressLabels(deployment.urls ?? [], resources)[0];
  const ran = Date.parse(deployment.events.findLast((event) => hasTime(event))?.ts ?? '');
  const started = Date.parse(deployment.startedAt ?? '');
  const migrates = Object.values(resources).some((resource) => resource.properties.releaseCommand !== undefined);
  // The last attempt's stack is still going away: a deploy has to wait for it.
  const isAwsBusy =
    state.deployTarget?.status === 'blocked' && (state.deployTarget.stackStatus ?? '').endsWith('IN_PROGRESS');

  return (
    <div className="r-failed w-enter">
      <header className="w-hero">
        <h1 className="w-title">
          {story === undefined ? (
            <WithCode text={failedTitle(deployment, model, aftermath, explained[0]?.id)} />
          ) : (
            <>
              <span className="w-title-code">{story.part}</span> didn't start on AWS
            </>
          )}
        </h1>
        <p className={`w-lede${rollback === undefined ? '' : ' r-failed-undo'}`} data-rollback={rollback}>
          {rollback !== undefined && <StatusMark size="small" status={ROLLBACK_MARK[rollback]} />}
          <span>
            {aftermathText(aftermath, state, model, update, rollback)}
            {aftermath === 'restored' && migrates ? ' Any database changes from your migrations stay.' : ''}
          </span>
        </p>
        {Number.isFinite(ran) && Number.isFinite(started) && ran > started && (
          <p className="r-failed-when">
            {retries > 0 ? `Attempt ${retries + 1} stopped` : 'Stopped'} at{' '}
            {new Date(ran).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })} after{' '}
            {spokenDuration(ran - started)}
          </p>
        )}
        {/* Once init has ended, nothing here says when AWS is done, or that it could not delete something. */}
        {(aftermath === 'unknown' ||
          rollback === 'failed' ||
          (isStopped && rollback !== 'done' && (aftermath === 'removed' || aftermath === 'restored'))) && (
          <div className="r-stopped-link">
            <StackLink state={state}>Open stack in AWS console</StackLink>
          </div>
        )}
        {aftermath === 'live' && (
          <div className="r-stopped-link">
            {address !== undefined && (
              <ButtonLink
                href={address.url}
                icon={<BiLinkExternal size={14} />}
                iconPosition="end"
                rel="noreferrer"
                target="_blank"
                variant="secondary"
              >
                {address.action}
              </ButtonLink>
            )}
            <StackLink state={state}>Open stack in AWS console</StackLink>
          </div>
        )}
      </header>

      {deployment.keptPartialProgress === true && (
        <Alert className="r-kept" tone="warning" title="New resources from this attempt stay on AWS and are billed">
          Your next deploy will reuse them. To restore the previous version, run:
          <CommandLine command={stackCommand('stack recover', target)} fill label="Copy recover command" />
        </Alert>
      )}

      {!interrupted && (
        <dl className="w-card w-fail">
          <div className="w-fail-row is-cause">
            <dt>What happened</dt>
            <dd>
              {story !== undefined ? (
                <WithCode text={story.happened} />
              ) : explained[0] !== undefined ? (
                <WithCode text={explained[0].cause} />
              ) : (
                <>
                  <WithCode
                    text={lines[0] ?? "Couldn't tell why the deploy failed. Check the full error or deploy log below."}
                  />
                  {lines.length > 1 && <pre className="r-error">{lines.slice(1, 8).join('\n')}</pre>}
                </>
              )}
            </dd>
          </div>
          {story !== undefined && (
            <div className="w-fail-row">
              <dt>Why</dt>
              <dd>
                <WithCode text={story.why} />
              </dd>
            </div>
          )}
          {repairs.length > 0 && agentFix === undefined && (
            <div className="w-fail-row">
              <dt>Already tried</dt>
              <dd>
                {repairs.some((repair) => repair.applied) ? (
                  <>
                    {capitalize(agentName)} updated{' '}
                    {triedOn.length > 0 && (
                      <>
                        <CodeNames names={triedOn} /> in{' '}
                      </>
                    )}
                    <span className="w-code">{configPath}</span>. That didn't fix it.
                  </>
                ) : (
                  <>
                    {capitalize(agentName)} checked the code again and found nothing to change in{' '}
                    <span className="w-code">{configPath}</span>.
                  </>
                )}
              </dd>
            </div>
          )}
        </dl>
      )}

      {!interrupted && (
        <TheFix
          isStopped={isStopped}
          onAwsSignIn={onAwsSignIn}
          agentFix={agentFix}
          agentName={agentName}
          configPath={configPath}
          excerpt={excerpt}
          explained={explained}
          hook={hook}
          state={state}
          story={story}
        />
      )}

      {isAwsBusy && !isStopped && (
        <Alert className="r-after-fix" tone="warning" title="AWS is still working on this stack">
          This usually takes a few minutes. Press Deploy again once it's done.
        </Alert>
      )}
      <div className="w-actions r-failed-actions">
        {isWaitingOnYou && (
          <CopyButton
            ariaLabel={`Copy prompt for ${agentName}`}
            className="w-big"
            copiedLabel={`Copied. Paste it in ${agentName}`}
            label={`Copy prompt for ${agentName}`}
            value={fixPrompt({ state, message, story, explained, configPath })}
            variant="primary"
          />
        )}
        {/* After a failed script the app runs: the script's own command above is the way on, not another deploy. */}
        {!isStopped && hook === undefined && (
          // AWS refuses a deploy while it undoes the last one.
          <Tooltip content="AWS is still undoing the failed deploy" disabled={rollback !== 'running'} placement="top">
            <span className="r-failed-again">
              <Button
                className="w-big"
                disabled={rollback === 'running'}
                isLoading={busy === 'deploy'}
                onClick={onDeployAgain}
                variant={isWaitingOnYou ? 'secondary' : 'primary'}
              >
                Deploy again
              </Button>
            </span>
          </Tooltip>
        )}
        {isAboutCode && !isStopped && (
          <LinkButton
            onClick={() => onBackToFile(changedAt ?? excerpt?.find((line) => line.isMarked)?.number ?? 1)}
            tone="muted"
          >
            {agentFix === undefined ? 'Edit' : 'Open'} {configPath}
          </LinkButton>
        )}
        {explained[0]?.id.startsWith('aws-') === true && !isStopped && (
          <LinkButton onClick={onBackToDeploy} tone="muted">
            Change AWS profile or region
          </LinkButton>
        )}
      </div>
      {isStopped && hook === undefined && (
        <div className="r-after-fix">
          <LabelledCommand
            command={stackCommand('deploy', target)}
            copyLabel="Copy deploy command"
            label="Run this in your project folder to deploy again:"
          />
        </div>
      )}

      {!isStopped && (
        <div className="r-after-fix">
          <AccountBox {...accountActions} busy={busy} isLocked={busy === 'deploy'} state={state} />
        </div>
      )}

      <FailureDetails
        isLogOpen={!interrupted && (lines.length === 0 || lines[0]!.startsWith('The deploy stopped without'))}
        message={message}
        model={model}
        resources={resources}
        state={state}
      />
    </div>
  );
}

const hasTime = (event: unknown): event is { ts: string } =>
  typeof event === 'object' && event !== null && typeof (event as { ts?: unknown }).ts === 'string';

/** An estimate in the words of every other screen: "$32/month + usage". */
const priceText = (state: WizardState, price: PriceEstimate | undefined): string | undefined => {
  if (price === undefined || state.composition === undefined) return undefined;
  const estimate = estimateOf({ ...state, composition: { ...state.composition, price } });
  return estimate && `${estimate.totalText}/month${estimate.usage ? ' + usage' : ''}`;
};

/** What to change, when it is known: the agent's change waiting to be deployed, the fix in this project, or the advice. */
function TheFix({
  isStopped,
  onAwsSignIn,
  state,
  story,
  explained,
  agentFix,
  agentName,
  configPath,
  excerpt,
  hook
}: {
  state: WizardState;
  story: ReturnType<typeof failureStory>;
  explained: ReturnType<typeof explainDeployFailure>;
  agentFix: NonNullable<Deployment['repairs']>[number] | undefined;
  agentName: string;
  configPath: string;
  excerpt: ConfigLine[] | undefined;
  /** The script that failed after the deploy. */
  hook: string | undefined;
  isStopped: boolean;
  onAwsSignIn: (action: AwsSignInAction) => void;
}) {
  if (agentFix !== undefined) {
    const changed = agentFix.changedResources ?? [];
    const change = changeExcerpt(agentFix.changes ?? []);
    const before = priceText(state, agentFix.price?.before);
    const after = priceText(state, agentFix.price?.after);
    return (
      <section aria-label="Fix" className="w-card w-fix">
        <p className="w-fix-label">Fix</p>
        <h2 className="w-fix-title">
          {capitalize(agentName)} changed <CodeNames names={changed.length === 0 ? [configPath] : changed} />
        </h2>
        <p className="w-fix-text">
          {before !== undefined && after !== undefined && before !== after && (
            <>
              Estimated cost changes from {before} to <strong>{after}</strong>.{' '}
            </>
          )}
          The fix is saved in <span className="w-code">{configPath}</span> and isn't deployed yet.
        </p>
        {change !== undefined && <ConfigLines filename={configPath} lines={change.lines} more={change.more} />}
      </section>
    );
  }
  if (story !== undefined) {
    return (
      <section aria-label="Fix" className="w-card w-fix">
        <p className="w-fix-label">Fix</p>
        <h2 className="w-fix-title">
          <WithCode text={story.fix} />
        </h2>
        {story.location !== undefined && <p className="w-fix-location">{story.location}</p>}
        <p className="w-fix-text">
          <WithCode text={story.fixDetail} />
        </p>
        {excerpt !== undefined && <ConfigLines filename={configPath} lines={excerpt} />}
      </section>
    );
  }
  const [first] = explained;
  if (hook !== undefined) {
    return (
      <section aria-label="Fix" className="w-card w-fix">
        <p className="w-fix-label">Fix</p>
        <h2 className="w-fix-title">
          Fix the problem, then run <span className="w-code">{hook}</span> again
        </h2>
        {first !== undefined && (
          <p className="w-fix-text">
            <WithCode text={first.action} />
          </p>
        )}
        <CommandLine
          className="r-fix-command"
          command={scriptCommand(hook, stackTarget(state))}
          fill
          label={`Copy command to run ${hook}`}
        />
      </section>
    );
  }
  if (first === undefined) return null;
  return (
    <section aria-label="Fix" className="w-card w-fix">
      <p className="w-fix-label">Fix</p>
      <p className="w-fix-text is-lead">
        <WithCode text={first.action} />
      </p>
      <FixAction explanation={first} isStopped={isStopped} onAwsSignIn={onAwsSignIn} state={state} />
    </section>
  );
}

/**
 * Signing in again from the failure itself: the button, the sign-in running, and once it worked, a line that says so
 * above this screen's Deploy again.
 */
function ExpiredSignIn({
  state,
  kind,
  onAwsSignIn
}: {
  state: WizardState;
  kind: 'sso' | 'login';
  onAwsSignIn: (action: AwsSignInAction) => void;
}) {
  const [hasStarted, setStarted] = useState(false);
  const isSignedIn = hasStarted && state.awsSignIn === undefined && state.awsIdentity?.available === true;
  if (isSignedIn) {
    return <p className="w-check-meta">Signed in to AWS. Deploy again to continue.</p>;
  }
  return (
    <SignIn
      isLocked={false}
      kind={kind}
      onSignIn={(action) => {
        setStarted(action === 'start');
        onAwsSignIn(action);
      }}
      state={state}
    />
  );
}

/** The button that does the advice, for the failures that have one. */
function FixAction({
  explanation,
  isStopped,
  onAwsSignIn,
  state
}: {
  explanation: ReturnType<typeof explainDeployFailure>[number];
  isStopped: boolean;
  onAwsSignIn: (action: AwsSignInAction) => void;
  state: WizardState;
}): ReactNode {
  const { id, cause, link } = explanation;
  const profileName = state.awsProfiles?.selected ?? state.awsIdentity?.profile;
  const profile = state.awsProfiles?.available.find((candidate) => candidate.name === profileName);
  // With `stacktape init` gone, the next deploy runs in a terminal, which signs in by itself.
  if (id === 'aws-credentials-expired' && (profile?.kind === 'sso' || profile?.kind === 'login') && !isStopped) {
    return <ExpiredSignIn kind={profile.kind} onAwsSignIn={onAwsSignIn} state={state} />;
  }
  if (id === 'aws-access-denied') {
    const account = state.awsIdentity?.available === true ? state.awsIdentity.accountId : undefined;
    const request = [
      `I'm trying to deploy ${state.projectName} to AWS${account === undefined ? '' : ` account ${account}`} with Stacktape, and AWS denied access. ${cause.replaceAll('`', '')}`,
      'Can you give this identity administrator access to the account, or add the permissions Stacktape needs to deploy? Docs: https://docs.stacktape.com/for-ctos/aws-permissions'
    ].join('\n\n');
    return (
      <div className="w-fix-actions">
        <CopyButton
          ariaLabel="Copy request for your AWS admin"
          copiedLabel="Copied"
          label="Copy request for your AWS admin"
          value={request}
          variant="secondary"
        />
      </div>
    );
  }
  if (link === undefined || link.url.startsWith('/')) return null;
  return (
    <div className="w-fix-actions">
      <ButtonLink
        href={link.url}
        icon={<BiLinkExternal size={14} />}
        iconPosition="end"
        rel="noreferrer"
        target="_blank"
        variant="secondary"
      >
        {link.label}
      </ButtonLink>
    </div>
  );
}

/** The raw error and the deploy's log, for who wants them. */
function FailureDetails({
  message,
  model,
  resources,
  state,
  isLogOpen
}: {
  message: string;
  model: DeployModel;
  resources: ReturnType<typeof resourcesOf>;
  state: WizardState;
  /** Nothing above says why, so the log is open from the start. */
  isLogOpen: boolean;
}) {
  const [showError, setShowError] = useState(false);
  const [showDetails, setShowDetails] = useState(isLogOpen);
  return (
    <section aria-label="Deploy details" className="w-fail-more">
      {message.trim() !== '' && (
        <>
          <button
            aria-controls="full-error"
            aria-expanded={showError}
            className="w-disclosure"
            onClick={() => setShowError(!showError)}
            type="button"
          >
            <BiChevronRight aria-hidden className="w-chevron" size={16} />
            Full error
          </button>
          <Expand id="full-error" isOpen={showError}>
            <pre className="w-log">{message}</pre>
          </Expand>
        </>
      )}
      <button
        aria-controls="failed-deploy-log"
        aria-expanded={showDetails}
        className="w-disclosure"
        onClick={() => setShowDetails(!showDetails)}
        type="button"
      >
        <BiChevronRight aria-hidden className="w-chevron" size={16} />
        Deploy log
      </button>
      <Expand id="failed-deploy-log" isOpen={showDetails}>
        <DeployActivity
          className="is-inline"
          context={{ resources, services: state.facts?.services ?? [] }}
          failed
          initialView="log"
          initiallyOpen={['DEPLOY']}
          live={false}
          model={model}
        />
      </Expand>
    </section>
  );
}

/** A few lines of the configuration with the ones that matter marked, so the fix and its place are read together. */
function ConfigLines({ filename, lines, more = 0 }: { filename: string; lines: ConfigLine[]; more?: number }) {
  const isChange = lines.some((line) => line.isRemoved === true || line.number === undefined);
  return (
    <figure className="r-lines">
      <figcaption>{filename}</figcaption>
      <pre>
        {lines.map((line, index) => (
          <span
            className={line.isRemoved === true ? 'is-removed' : line.isMarked ? 'is-marked' : undefined}
            // oxlint-disable-next-line react/no-array-index-key -- a fixed list; a removed line has no number.
            key={index}
          >
            <span aria-hidden className="r-lines-number">
              {line.number ?? ''}
            </span>
            {isChange && <span className="r-lines-sign">{line.isRemoved === true ? '−' : '+'}</span>}
            <span className="r-lines-text">{line.text}</span>
            {'\n'}
          </span>
        ))}
      </pre>
      {more > 0 && (
        <p className="r-lines-more">
          {more} more changed {more === 1 ? 'line' : 'lines'} in the file
        </p>
      )}
    </figure>
  );
}
