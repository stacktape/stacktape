import { Alert } from '@stacktape/ui-react/alert';
import { Button, ButtonLink } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { CopyButton } from '@stacktape/ui-react/copy-button';
import { useMemo, useState, type ReactNode } from 'react';
import { BiChevronRight, BiLinkExternal } from 'react-icons/bi';
import { Expand } from '../../components/Expand';
import { WithCode } from '../../components/FailureExplanation';
import { resourcesOf } from '../../config-resources';
import { scriptCommand, stackCommand } from '../../deploy-commands';
import { spokenDuration, type DeployModel } from '../../deploy-model';
import type { PriceEstimate, WizardState } from '../../session';
import { estimateOf } from '../review-costs';
import { aftermathOf, wasInterrupted, type Aftermath } from './aftermath';
import { DeployActivity } from './DeployActivity';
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
import { addressLabels } from './live';
import { isUpdate } from './run-state';
import { agentNameOf, capitalize, CodeNames, LabelledCommand, stackTarget, StackLink, StoppedMark } from './target';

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
  'docker-not-running': 'Docker is not running',
  'aws-credentials-expired': 'Your AWS sign-in expired',
  'aws-access-denied': 'AWS refused the deploy',
  'aws-quota': 'Your AWS account reached a limit',
  'container-out-of-memory': 'Your app ran out of memory',
  'health-check-failed': 'Your app failed its health check',
  'container-health-check-failed': 'Your app failed its health check',
  'module-not-found': 'Your app is missing a package',
  'lambda-package-too-large': 'A function is too large for AWS',
  'docker-hub-rate-limit': 'Docker Hub refused a download'
};

/** The script that failed after the deploy was done, as the file names it. */
const failedHookOf = (deployment: Deployment): string | undefined =>
  /afterDeploy hook (\S+) failed/i.exec(deployment.outcome?.message ?? '')?.[1];

/** What stopped, as the page's title. */
const failedTitle = (deployment: Deployment, model: DeployModel, aftermath: Aftermath, cause: string | undefined) => {
  if (wasInterrupted(deployment)) return 'The deploy was stopped';
  if (aftermath === 'live') {
    const hook = failedHookOf(deployment);
    return `Your app is deployed, but ${hook === undefined ? 'a later step' : `\`${hook}\``} failed`;
  }
  if (cause !== undefined && FAILURE_TITLES[cause] !== undefined) return FAILURE_TITLES[cause];
  const failed = model.phases.find((phase) => phase.status === 'failed')?.id;
  if (failed === 'BUILD_AND_PACKAGE') return 'The build failed';
  if (failed === 'UPLOAD') return 'The upload to AWS failed';
  return `The deploy to ${deployment.stage} failed`;
};

/** What the failed deploy leaves on AWS, and whether that costs anything. */
const aftermathText = (
  aftermath: Aftermath,
  deployment: Deployment,
  update: boolean,
  /** Nothing of this stage costs anything: it is a first deploy and no secret was saved for it. */
  billsNothing: boolean
): string => {
  const { stage } = deployment;
  switch (aftermath) {
    case 'nothing':
      if (wasInterrupted(deployment)) {
        return `AWS hadn't started creating your app.${billsNothing ? ' Nothing is billed.' : ''}`;
      }
      return update
        ? `Nothing changed on AWS. ${stage} still runs the version from before.`
        : 'Nothing was created on AWS, so there is nothing to pay for.';
    case 'removed':
      return `AWS is deleting everything this deploy created. ${
        billsNothing ? 'Nothing will stay running or billed.' : 'Only your saved secrets stay, at $0.40/month each.'
      }`;
    case 'restored':
      return `AWS is restoring ${stage} to the previous version. Your app keeps running.`;
    case 'kept':
      return `Your app keeps running on ${stage}.`;
    case 'live':
      return 'Your app is running on AWS and being billed. Only the step after deploy needs to run again.';
    case 'unknown':
      return 'AWS may still be running the deploy, and anything it creates is billed. Check the stack before you deploy again.';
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
  onBackToDeploy,
  onBackToFile
}: {
  state: WizardState;
  model: DeployModel;
  busy: string | undefined;
  /** `stacktape init` has ended, so the next deploy starts from the terminal. */
  isStopped: boolean;
  onDeployAgain: () => void;
  onBackToDeploy: () => void;
  /** Opens the configuration at a line of it. */
  onBackToFile: (line: number) => void;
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
              <span className="w-title-code">{story.part}</span> did not start on AWS
            </>
          )}
        </h1>
        <p className="w-lede">
          {aftermathText(aftermath, deployment, update, !update && (state.secrets?.set.length ?? 0) === 0)}
          {aftermath === 'restored' && migrates ? ' Database changes from your migrations stay.' : ''}
        </p>
        <p className="r-failed-when">
          Stage <span className="w-code">{deployment.stage}</span>
          {Number.isFinite(ran) && Number.isFinite(started) && ran > started && (
            <>
              {' · '}
              {retries > 0 ? `Attempt ${retries + 1} ` : ''}
              {interrupted ? (retries > 0 ? 'stopped' : 'Stopped') : retries > 0 ? 'failed' : 'Failed'} at{' '}
              {new Date(ran).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}, after{' '}
              {spokenDuration(ran - started)}
            </>
          )}
        </p>
        {isStopped && <StoppedMark />}
        {aftermath === 'unknown' && (
          <div className="r-stopped-link">
            <StackLink state={state}>Open the stack in the AWS console</StackLink>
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
            <StackLink state={state}>See the stack in the AWS console</StackLink>
          </div>
        )}
      </header>

      {deployment.keptPartialProgress === true && (
        <Alert className="r-kept" tone="warning" title="Resources from this attempt stay on AWS and are billed">
          Deploying again reuses them. To restore the previous version:
          <CommandLine command={stackCommand('stack recover', target)} fill label="Copy the recover command" />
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
                    text={lines[0] ?? 'Could not identify the cause. Check the full error or deploy log below.'}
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
                    {capitalize(agentName)} changed{' '}
                    {triedOn.length > 0 && (
                      <>
                        <CodeNames names={triedOn} /> in{' '}
                      </>
                    )}
                    <span className="w-code">{configPath}</span>. That did not fix it.
                  </>
                ) : (
                  <>
                    {capitalize(agentName)} read the code again and found nothing to change in{' '}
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
        <Alert className="r-after-fix" tone="warning" title="AWS is still working on the last attempt">
          Deploy again when it is done, usually in a few minutes.
        </Alert>
      )}
      <div className="w-actions r-failed-actions">
        {isWaitingOnYou && (
          <CopyButton
            ariaLabel={`Copy a prompt for ${agentName}`}
            className="w-big"
            copiedLabel={`Copied. Paste it into ${agentName}`}
            label={`Copy a prompt for ${agentName}`}
            value={fixPrompt({ state, message, story, explained, configPath })}
            variant="primary"
          />
        )}
        {/* After a failed script the app runs: the script's own command above is the way on, not another deploy. */}
        {!isStopped && hook === undefined && (
          <Button
            className="w-big"
            isLoading={busy === 'deploy'}
            onClick={onDeployAgain}
            variant={isWaitingOnYou ? 'secondary' : 'primary'}
          >
            Deploy again
          </Button>
        )}
        {isAboutCode && !isStopped && (
          <button
            className="w-link w-small"
            onClick={() => onBackToFile(changedAt ?? excerpt?.find((line) => line.isMarked)?.number ?? 1)}
            type="button"
          >
            {agentFix === undefined ? 'Edit' : 'Open'} {configPath}
          </button>
        )}
        {explained[0]?.id.startsWith('aws-') === true && !isStopped && (
          <button className="w-link w-small" onClick={onBackToDeploy} type="button">
            Change the AWS profile or region
          </button>
        )}
      </div>
      {isStopped && hook === undefined && (
        <div className="r-after-fix">
          <LabelledCommand
            command={stackCommand('deploy', target)}
            copyLabel="Copy deploy command"
            label="Deploy again from your project folder:"
          />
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
}) {
  if (agentFix !== undefined) {
    const changed = agentFix.changedResources ?? [];
    const change = changeExcerpt(agentFix.changes ?? []);
    const before = priceText(state, agentFix.price?.before);
    const after = priceText(state, agentFix.price?.after);
    return (
      <section aria-label="The fix" className="w-card w-fix">
        <p className="w-fix-label">The fix</p>
        <h2 className="w-fix-title">
          {capitalize(agentName)} changed <CodeNames names={changed.length === 0 ? [configPath] : changed} />
        </h2>
        <p className="w-fix-text">
          {before !== undefined && after !== undefined && before !== after && (
            <>
              The estimate goes from {before} to <strong>{after}</strong>.{' '}
            </>
          )}
          <span className="w-code">{configPath}</span> already has the change. It isn't deployed yet.
        </p>
        {change !== undefined && <ConfigLines filename={configPath} lines={change.lines} more={change.more} />}
      </section>
    );
  }
  if (story !== undefined) {
    return (
      <section aria-label="The fix" className="w-card w-fix">
        <p className="w-fix-label">The fix</p>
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
      <section aria-label="The fix" className="w-card w-fix">
        <p className="w-fix-label">The fix</p>
        <h2 className="w-fix-title">
          Fix the cause, then run <span className="w-code">{hook}</span> again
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
          label={`Copy the command that runs ${hook}`}
        />
      </section>
    );
  }
  if (first === undefined) return null;
  return (
    <section aria-label="The fix" className="w-card w-fix">
      <p className="w-fix-label">The fix</p>
      <p className="w-fix-text is-lead">
        <WithCode text={first.action} />
      </p>
      <FixAction explanation={first} state={state} />
    </section>
  );
}

/** The button that does the advice, for the failures that have one. */
function FixAction({
  explanation,
  state
}: {
  explanation: ReturnType<typeof explainDeployFailure>[number];
  state: WizardState;
}): ReactNode {
  const { id, cause, link } = explanation;
  const profileName = state.awsProfiles?.selected ?? state.awsIdentity?.profile;
  const profile = state.awsProfiles?.available.find((candidate) => candidate.name === profileName);
  if (id === 'aws-credentials-expired' && profile?.kind === 'sso') {
    return (
      <CommandLine
        className="r-fix-command"
        command={`aws sso login --profile ${profile.name}`}
        fill
        label="Copy the sign-in command"
      />
    );
  }
  if (id === 'aws-access-denied') {
    const account = state.awsIdentity?.available === true ? state.awsIdentity.accountId : undefined;
    const request = [
      `I am deploying ${state.projectName} to AWS${account === undefined ? '' : ` account ${account}`} with Stacktape, and AWS refused it. ${cause.replaceAll('`', '')}`,
      'Please give this identity administrator access to the account, or allow that action and the others a Stacktape deploy needs: https://docs.stacktape.com/stacktape-console/aws-permissions'
    ].join('\n\n');
    return (
      <div className="w-fix-actions">
        <CopyButton
          ariaLabel="Copy a request for your AWS administrator"
          copiedLabel="Copied"
          label="Copy a request for your AWS administrator"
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
    <section aria-label="Details" className="w-fail-more">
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
          failedPart={failedPartOf(message, resources)}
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
