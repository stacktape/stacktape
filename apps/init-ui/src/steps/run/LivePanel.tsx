import { hasSeparateSite, STAGE_SLEEP_DECISION } from '@stacktape/config-inference/compose/stage-sleep';
import { ButtonLink } from '@stacktape/ui-react/button';
import { CopyIconButton } from '@stacktape/ui-react/copy-button';
import { Dialog } from '@stacktape/ui-react/dialog';
import { Fragment, useState } from 'react';
import { BiLinkExternal } from 'react-icons/bi';
import { ConsoleOfferCard } from '../../components/ConsoleOfferCard';
import { InfoTip } from '../../components/InfoTip';
import { PipelineCard } from '../../components/PipelineCard';
import { DECISION_COPY } from '../../decisions';
import { cli } from '../../deploy-commands';
import { spokenDuration, type DeployModel } from '../../deploy-model';
import { leftOutSecrets } from '../../secrets-model';
import type { AccessKey, SignInRequest, WizardState } from '../../session';
import { fileSleepOf, sleepOffReason } from '../../stage-sleep';
import { estimateOf } from '../review-costs';
import { DeployActivity } from './DeployActivity';
import type { RunContext } from './DeploySteps';
import { addressLabels, isPublicDatabase, pendingMigration, spoken } from './live';
import { CodingAgentRow, CommandsRow, MigrationRow, SkippedSecretsRow } from './LiveSteps';
import { agentNameOf, capitalize, CodeNames, stackTarget } from './target';

const sleepCopy = DECISION_COPY[STAGE_SLEEP_DECISION]!;

/**
 * The right side of Live: one card with the result (the app's addresses, what it costs, the way to the Console and the
 * deploy's log), then one list of what can be done next, its last row the terminal commands. Everything that is more
 * than a line opens when it is asked for.
 */
export function LivePanel({
  state,
  model,
  context,
  update,
  busy,
  isStopped,
  onPipeline,
  onPipelineAccess,
  onConnectCodingAgent,
  onRecheck,
  onSignIn,
  onConnectConsole
}: {
  state: WizardState;
  model: DeployModel;
  context: RunContext;
  update: boolean;
  busy: string | undefined;
  /** `stacktape init` has ended. The app is live either way; only what the page would ask of it is off. */
  isStopped: boolean;
  onPipeline: (stage: string, region: string) => void;
  /** Creates the pipeline's AWS access; an access key made for it comes back once. */
  onPipelineAccess: (newKey: boolean) => Promise<AccessKey | undefined>;
  onConnectCodingAgent: () => void;
  onRecheck: () => void;
  onSignIn: (request: SignInRequest) => Promise<WizardState>;
  onConnectConsole: () => Promise<WizardState | undefined>;
}) {
  const deployment = state.deployment!;
  const { resources } = context;
  const target = stackTarget(state);
  const addresses = addressLabels(deployment.urls ?? [], resources);
  const events = deployment.events as Array<{ ts?: string }>;
  const elapsed = Date.parse(events.at(-1)?.ts ?? '') - Date.parse(deployment.startedAt ?? events[0]?.ts ?? '');
  const estimate = estimateOf(state);
  const sleep = fileSleepOf(state);
  const idleMinutes =
    sleep === undefined || sleepOffReason(sleep, deployment.stage) !== undefined ? undefined : sleep.idleMinutes;
  const repair = deployment.repairs?.findLast((entry) => entry.applied);
  const migration = pendingMigration(state);
  // One the Deploy step gave a reason to leave out can wait; it is on that step's list, not here.
  const skipped = leftOutSecrets(state).filter((secret) => secret.reason === undefined);
  // A deploy that ran signed in is in the Console already, so it is a way to look at the app, not a next step.
  const isInConsole = (state.consoleConnection?.status ?? 'linked') === 'linked';
  const stageUrl = `${state.consoleUrl ?? 'https://console.stacktape.com'}/projects/${state.projectName}/${deployment.stage}/overview`;
  const hasNextSteps =
    migration !== undefined ||
    skipped.length > 0 ||
    !isInConsole ||
    state.codingAgentSetup !== undefined ||
    state.gitHost !== undefined;

  return (
    <div className="r-live w-enter">
      <section aria-label="Live" className="w-card w-live">
        {addresses.length === 0 ? (
          <p className="w-live-note">
            All resources were created. There's no web address to open.
            {isPublicDatabase(resources) && ' The database accepts connections from the internet with its password.'}
          </p>
        ) : (
          // One row per address, the same for one or several: the address with its copy button, and Open.
          <ul aria-label="Addresses" className="w-live-addresses">
            {addresses.map((entry, index) => (
              <li className={index === 0 ? 'is-primary' : undefined} key={entry.url}>
                <span className="w-live-where">
                  {addresses.length > 1 && <span className="w-live-label">{entry.label}</span>}
                  <span className="w-live-address">
                    <a className="w-live-url" href={entry.url} rel="noreferrer" target="_blank" title={entry.url}>
                      <UrlText url={entry.url} />
                    </a>
                    <CopyIconButton label={`Copy ${spoken(entry.label)} address`} size={32} value={entry.url} />
                  </span>
                </span>
                <ButtonLink
                  className={index === 0 ? 'w-big' : 'w-live-open'}
                  href={entry.url}
                  icon={<BiLinkExternal size={index === 0 ? 15 : 14} />}
                  iconPosition="end"
                  rel="noreferrer"
                  target="_blank"
                  variant={index === 0 ? 'primary' : 'secondary'}
                >
                  {entry.action}
                </ButtonLink>
              </li>
            ))}
          </ul>
        )}
        <div className="r-result">
          <dl className="r-facts">
            {estimate !== undefined && (
              <div className="is-price">
                <dt>Estimated cost</dt>
                <dd>
                  <span>
                    <strong>{estimate.totalText}</strong>/month{estimate.usage ? ' + usage' : ''}
                  </span>
                  <InfoTip about="the estimated cost" placement="bottom">
                    This estimate uses AWS list prices in {estimate.region} for what runs all month
                    {estimate.secrets === undefined ? '' : `, including stored secrets (${estimate.secrets.count})`}.
                    {estimate.usage ? ' AWS bills requests and traffic separately based on usage.' : ''}
                    {estimate.unpriced.length > 0
                      ? ` The total excludes ${estimate.unpriced.join(', ')} because pricing isn't available.`
                      : ''}{' '}
                    To stop paying, delete the stack. The command is under Terminal commands on this page.
                  </InfoTip>
                </dd>
              </div>
            )}
            {elapsed > 0 && (
              <div>
                <dt>{update ? 'Updated in' : 'Deployed in'}</dt>
                <dd>{spokenDuration(elapsed)}</dd>
              </div>
            )}
            {idleMinutes !== undefined && (
              <div>
                <dt>{sleepCopy.label({})}</dt>
                <dd>
                  After {idleMinutes} minutes
                  <InfoTip about="sleep" placement="bottom">
                    {sleepCopy.detail(
                      {
                        minutes: idleMinutes,
                        databases: state.composition?.price?.sleep?.databases,
                        hasSeparateSite: hasSeparateSite(resources)
                      },
                      'on'
                    )}
                  </InfoTip>
                </dd>
              </div>
            )}
          </dl>
          <div className="r-result-links">
            {isInConsole && (
              <a className="w-link w-small" href={stageUrl} rel="noreferrer" target="_blank">
                Open in the Console
              </a>
            )}
            <DeploymentLogs context={context} model={model} update={update} />
          </div>
        </div>
        {repair !== undefined && (
          <p className="w-live-note is-last">
            An earlier deploy failed. {capitalize(agentNameOf(state) ?? 'the coding agent')} updated{' '}
            <CodeNames names={repair.changedResources ?? [target.configPath]} /> in{' '}
            <span className="w-code">{target.configPath}</span> and deployed again.
          </p>
        )}
      </section>

      {hasNextSteps && <h2 className="w-next-title">Next steps</h2>}
      <ul className={`w-card w-next${hasNextSteps ? '' : ' is-alone'}`}>
        {migration !== undefined && <MigrationRow migration={migration} target={target} />}
        {skipped.length > 0 && <SkippedSecretsRow secrets={skipped} target={target} />}
        {!isInConsole && (
          <ConsoleOfferCard
            isLocked={isStopped}
            isRechecking={busy === 'recheck'}
            onConnect={onConnectConsole}
            onRecheck={onRecheck}
            onSignIn={onSignIn}
            stage={deployment.stage}
            stageUrl={stageUrl}
            state={state}
          />
        )}
        {state.codingAgentSetup !== undefined && (
          <CodingAgentRow
            isBusy={busy === 'coding-agent'}
            isLocked={isStopped}
            onConnect={onConnectCodingAgent}
            setup={state.codingAgentSetup}
            stage={deployment.stage}
          />
        )}
        {state.gitHost !== undefined && (
          <PipelineCard
            isBusy={busy === 'pipeline'}
            isLocked={isStopped}
            onAccess={onPipelineAccess}
            onWrite={onPipeline}
            region={deployment.region}
            stage={deployment.stage}
            state={state}
          />
        )}
        <CommandsRow resources={resources} state={state} target={target} />
      </ul>
      <p className="r-live-terminal">
        {isStopped ? (
          <>
            <span className="w-code">{cli('init')}</span> stopped, so you can't run actions from here. Your app keeps
            running on AWS.
          </>
        ) : (
          <>
            You can stop <span className="w-code">{cli('init')}</span> in your terminal when you're done. Your app keeps
            running on AWS.
          </>
        )}
      </p>
    </div>
  );
}

/** The deploy's log and steps, over the page, so reading them moves nothing on it. */
function DeploymentLogs({ context, model, update }: { context: RunContext; model: DeployModel; update: boolean }) {
  const [isOpen, setOpen] = useState(false);
  const changed = model.resources.filter(
    (resource) => resource.status === 'complete' && resource.action !== 'DELETE'
  ).length;
  return (
    <>
      <button aria-haspopup="dialog" className="w-link w-small" onClick={() => setOpen(true)} type="button">
        View deployment logs
      </button>
      <Dialog
        bodyClassName="r-logs-body"
        className="r-logs"
        initialFocus="dialog"
        onOpenChange={setOpen}
        open={isOpen}
        subtitle={
          changed === 0
            ? undefined
            : `This deploy ${update ? 'changed' : 'created'} ${changed} AWS ${changed === 1 ? 'resource' : 'resources'}.`
        }
        title="Deployment logs"
      >
        <DeployActivity context={context} initiallyOpen={['DEPLOY']} initialView="log" live={false} model={model} />
      </Dialog>
    </>
  );
}

/**
 * An address without its scheme, wrapping after a dot or a slash: a long one reads "acme-portal-dev-7f3a9c." over
 * "stacktape-app.com", not broken inside a name.
 */
function UrlText({ url }: { url: string }) {
  const parts = url.replace(/^https:\/\//, '').split(/(?<=[./])/);
  return (
    <>
      {parts.map((part, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- positions in a fixed string.
        <Fragment key={index}>
          {index > 0 && <wbr />}
          <span className="w-url-part">{part}</span>
        </Fragment>
      ))}
    </>
  );
}
