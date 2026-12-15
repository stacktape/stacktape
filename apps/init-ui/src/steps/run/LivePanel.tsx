import { hasSeparateSite, STAGE_SLEEP_DECISION } from '@stacktape/config-inference/compose/stage-sleep';
import { Alert } from '@stacktape/ui-react/alert';
import { Button, ButtonLink } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { Fragment, useState, type ReactNode } from 'react';
import { BiBot, BiCheck, BiChevronRight, BiCodeAlt, BiCopy, BiData, BiKey, BiLinkExternal } from 'react-icons/bi';
import { ConsoleOfferCard } from '../../components/ConsoleOfferCard';
import { Expand } from '../../components/Expand';
import { InfoTip } from '../../components/InfoTip';
import { PipelineCard } from '../../components/PipelineCard';
import { Row } from '../../components/RowList';
import { DECISION_COPY } from '../../decisions';
import { cli, deletionProtectedResources, secretCommand, stackCommand } from '../../deploy-commands';
import { spokenDuration, type DeployModel } from '../../deploy-model';
import { leftOutByKind, leftOutSecrets, type LeftOutSecret } from '../../secrets-model';
import type { AccessKey, SignInRequest, WizardState } from '../../session';
import { fileSleepOf, sleepOffReason } from '../../stage-sleep';
import { estimateOf } from '../review-costs';
import { DeployActivity } from './DeployActivity';
import type { RunContext } from './DeploySteps';
import { addressLabels, dataResources, isPublicDatabase, pendingMigration, spoken } from './live';
import {
  agentNameOf,
  capitalize,
  CodeNames,
  databaseAddressCommand,
  LabelledCommand,
  nextStackCommand,
  stackTarget
} from './target';

/** The right side of Live: the app's addresses and price, what to do next, and how to see or remove the deploy. */
const sleepCopy = DECISION_COPY[STAGE_SLEEP_DECISION]!;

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
  onConsoleConnection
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
  onConsoleConnection: (action: 'connect' | 'dismiss') => Promise<WizardState | undefined>;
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
  const savedSecrets = state.secrets?.set.length ?? 0;
  const repair = deployment.repairs?.findLast((entry) => entry.applied);
  const migration = pendingMigration(state);
  const { canWait, skipped } = leftOutByKind(leftOutSecrets(state));
  const isProtected = deletionProtectedResources(resources, target.stage).length > 0;
  // A deploy that ran signed in is in the Console already, so it is a way to look at the app, not a next step.
  const isInConsole = (state.consoleConnection?.status ?? 'linked') === 'linked';
  const stageUrl = `${state.consoleUrl ?? 'https://console.stacktape.com'}/projects/${state.projectName}/${deployment.stage}/overview`;
  // The Console and the coding agent lead the next steps; the rest is a quiet list under them. Turned down, the
  // Console's line goes to that list.
  const isConsoleLead = !isInConsole && state.consoleConnection?.status !== 'dismissed';
  const consoleRow = (
    <ConsoleOfferCard
      isLocked={isStopped}
      isRechecking={busy === 'recheck'}
      onConnect={() => onConsoleConnection('connect')}
      onDismiss={() => void onConsoleConnection('dismiss')}
      onRecheck={onRecheck}
      onSignIn={onSignIn}
      stage={deployment.stage}
      stageUrl={stageUrl}
      state={state}
    />
  );

  return (
    <div className="r-live w-enter">
      <section aria-label="Live" className="w-card w-live">
        {addresses.length === 0 ? (
          <p className="w-live-note">
            All resources were created. There's no web address to open.
            {isPublicDatabase(resources) && ' The database accepts connections from the internet with its password.'}
          </p>
        ) : (
          // One row per address, the same for one or several: what it is, the address, Open and Copy.
          <ul aria-label="Addresses" className="w-live-addresses">
            {addresses.map((entry, index) => (
              <li className={index === 0 ? 'is-primary' : undefined} key={entry.url}>
                <span className="w-live-where">
                  <span className="w-live-label">{entry.label}</span>
                  <a className="w-live-url" href={entry.url} rel="noreferrer" target="_blank" title={entry.url}>
                    <UrlText url={entry.url} />
                  </a>
                </span>
                <span className="w-live-row-actions">
                  <ButtonLink
                    className={index === 0 ? 'w-big' : undefined}
                    href={entry.url}
                    icon={<BiLinkExternal size={index === 0 ? 15 : 14} />}
                    iconPosition="end"
                    rel="noreferrer"
                    target="_blank"
                    variant={index === 0 ? 'primary' : 'secondary'}
                  >
                    {entry.action}
                  </ButtonLink>
                  <CopyAddress isBig={index === 0} label={entry.label} url={entry.url} />
                </span>
              </li>
            ))}
          </ul>
        )}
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
                  To stop paying, delete the stack at the bottom of this page
                  {savedSecrets > 0 ? ' and delete its stored secrets' : ''}.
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
          {isInConsole && (
            <div className="is-link">
              <a href={stageUrl} rel="noreferrer" target="_blank">
                Open in the Console <BiLinkExternal aria-hidden size={14} />
              </a>
            </div>
          )}
        </dl>
        {repair !== undefined && (
          <p className="w-live-note">
            An earlier deploy failed. {capitalize(agentNameOf(state) ?? 'the coding agent')} updated{' '}
            <CodeNames names={repair.changedResources ?? [target.configPath]} /> in{' '}
            <span className="w-code">{target.configPath}</span> and deployed again.
          </p>
        )}
      </section>

      <h2 className="w-next-title">Next steps</h2>
      {(isConsoleLead || state.codingAgentSetup !== undefined) && (
        <ul className="w-card w-next is-lead">
          {isConsoleLead && consoleRow}
          {state.codingAgentSetup !== undefined && (
            <CodingAgentRow
              isBusy={busy === 'coding-agent'}
              isLocked={isStopped}
              onConnect={onConnectCodingAgent}
              setup={state.codingAgentSetup}
              stage={deployment.stage}
            />
          )}
        </ul>
      )}
      <ul className="w-next is-quiet">
        {!isInConsole && !isConsoleLead && consoleRow}
        {migration !== undefined && (
          <Row
            description={
              <>
                The new database is empty. Your app may not work until you run{' '}
                <span className="w-code">{migration.command}</span>.
              </>
            }
            icon={<BiData size={17} />}
            label="Run database migrations"
            title="Run database migrations first"
          >
            {migration.database !== undefined && (
              <>
                <LabelledCommand
                  command={databaseAddressCommand(migration.database, target)}
                  copyLabel="Copy database URL command"
                  label="Get the database URL"
                />
                <LabelledCommand
                  command={`${migration.variable ?? 'DATABASE_URL'}="<database URL>" ${migration.command}`}
                  copyLabel="Copy migration command"
                  label="Run migrations with that URL"
                />
              </>
            )}
          </Row>
        )}
        {skipped.length > 0 && (
          <LeftOutRow
            description={
              <>
                <CodeNames names={skipped.map(({ variable }) => variable)} />{' '}
                {skipped.length === 1 ? "isn't" : "aren't"} saved in AWS.
              </>
            }
            id="secret-steps"
            secrets={skipped}
            target={target}
            title={skipped.length === 1 ? 'Skipped secret' : `${skipped.length} skipped secrets`}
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
        <Row
          description={`Run this after you change your code. It updates the ${deployment.stage} stack.`}
          icon={<BiCodeAlt size={17} />}
          title="Deploy from your terminal"
        >
          <CommandLine command={nextStackCommand('deploy', state)} fill label="Copy command" />
          <LabelledCommand
            command={nextStackCommand('delete', state)}
            copyLabel="Copy delete command"
            label={`Delete the stack${dataResources(resources).length > 0 ? ' and its data' : ''}${isProtected ? ' (turn off deletion protection first)' : ''}:`}
          />
        </Row>
        {/* Not a step left undone: the Deploy step said the app runs without these, so they come last, quietly. */}
        {canWait.length > 0 && (
          <LeftOutRow
            description={canWait.map(({ name, variable, reason }) => (
              <span className="r-later-secret" key={name}>
                <span className="w-code">{variable}</span> {`isn't needed yet. ${reason}`}
              </span>
            ))}
            id="later-secret-steps"
            isLater
            secrets={canWait}
            target={target}
            title={canWait.length === 1 ? 'Optional secret' : 'Optional secrets'}
          />
        )}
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

      <ManageDeployment context={context} model={model} state={state} update={update} />
    </div>
  );
}

/**
 * Secrets the configuration leaves out, as one next-step row with the steps to add them under it. `isLater`: the app
 * runs without them for now, so the row is quieter and opens its steps from a disclosure rather than a button.
 */
function LeftOutRow({
  id,
  title,
  description,
  secrets,
  target,
  isLater = false
}: {
  id: string;
  title: string;
  description: ReactNode;
  secrets: readonly LeftOutSecret[];
  target: ReturnType<typeof stackTarget>;
  isLater?: boolean;
}) {
  const [showSteps, setShowSteps] = useState(false);
  const label = `How to add ${secrets.length === 1 ? 'it' : 'them'}`;
  return (
    <Row
      action={
        isLater ? (
          <button
            aria-controls={id}
            aria-expanded={showSteps}
            className="w-disclosure"
            onClick={() => setShowSteps(!showSteps)}
            type="button"
          >
            <BiChevronRight aria-hidden className="w-chevron" size={16} />
            {label}
          </button>
        ) : (
          <Button
            aria-controls={id}
            aria-expanded={showSteps}
            onClick={() => setShowSteps(!showSteps)}
            variant="secondary"
          >
            {label}
          </Button>
        )
      }
      className={isLater ? 'is-later' : undefined}
      description={description}
      icon={<BiKey size={17} />}
      title={title}
    >
      <Expand id={id} isOpen={showSteps}>
        <div className="r-secret-steps">
          <LabelledCommand
            command={secrets
              .map(({ name }) => secretCommand(name, target.region, target.awsAccount, target.profile))
              .join('\n')}
            copyLabel="Copy command to store the secret"
            label="Save the value in AWS Secrets Manager (the command asks for it):"
          />
          <p>
            Add this to your app's <span className="w-code">environment</span> in{' '}
            <span className="w-code">{target.configPath}</span>, then deploy again:
          </p>
          {secrets.map(({ name, variable }) => (
            <span className="w-code" key={name}>{`${variable}: $Secret('${name}')`}</span>
          ))}
        </div>
      </Expand>
    </Row>
  );
}

/** What the deploy did, and removing it: two quiet rows at the end. */
function ManageDeployment({
  state,
  model,
  context,
  update
}: {
  state: WizardState;
  model: DeployModel;
  context: RunContext;
  update: boolean;
}) {
  const target = stackTarget(state);
  const { resources } = context;
  // `stacktape delete` refuses a stack with a protected resource, so the removal says what to change first.
  const protectedNames = deletionProtectedResources(resources, target.stage);
  const data = dataResources(resources);
  const savedSecrets = state.secrets?.set.length ?? 0;
  const [showRemoval, setShowRemoval] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const changed = model.resources.filter((resource) => resource.status === 'complete' && resource.action !== 'DELETE');

  return (
    <>
      <section aria-label="Deploy details" className="w-manage">
        <div className="w-manage-head">
          <div>
            <h2 className="w-manage-title">What the deploy did</h2>
            <p className="w-quiet">
              {changed.length > 0
                ? `This deploy ${update ? 'changed' : 'created'} ${changed.length} AWS ${changed.length === 1 ? 'resource' : 'resources'}.`
                : 'See the steps and log from this deploy.'}
            </p>
          </div>
          <button
            aria-controls="deploy-details"
            aria-expanded={showDetails}
            className="w-disclosure"
            onClick={() => setShowDetails(!showDetails)}
            type="button"
          >
            <BiChevronRight aria-hidden className="w-chevron" size={16} />
            View steps and log
          </button>
        </div>
        <Expand id="deploy-details" isOpen={showDetails}>
          <DeployActivity
            className="is-inline"
            context={context}
            initiallyOpen={['DEPLOY']}
            live={false}
            model={model}
          />
        </Expand>
      </section>

      <section aria-label="Delete this stack" className="w-manage">
        <div className="w-manage-head">
          <div>
            <h2 className="w-manage-title">Delete this stack</h2>
            <p className="w-quiet">
              You can delete every AWS resource in this stack from your terminal. Saved secrets stay at $0.40/month
              each.
              {data.length > 0 && (
                <>
                  {' '}
                  <strong>
                    All data in <CodeNames names={data} /> is deleted too, with no backup.
                  </strong>
                </>
              )}{' '}
              Your local code isn't touched.
              {protectedNames.length > 0 && (
                <>
                  {' '}
                  Deletion protection is on for <CodeNames names={protectedNames} />. Turn it off and deploy before
                  running <span className="w-code">stacktape delete</span>.
                </>
              )}
            </p>
          </div>
          <button
            aria-controls="delete-command"
            aria-expanded={showRemoval}
            className="w-disclosure"
            onClick={() => setShowRemoval(!showRemoval)}
            type="button"
          >
            <BiChevronRight aria-hidden className="w-chevron" size={16} />
            {protectedNames.length > 0 ? 'Delete steps' : 'Delete command'}
          </button>
        </div>
        <Expand id="delete-command" isOpen={showRemoval}>
          {protectedNames.length === 0 ? (
            <CommandLine command={stackCommand('delete', target)} fill label="Copy delete command" />
          ) : (
            <ol className="w-manage-steps">
              <li>
                <span className="w-quiet">
                  Set <span className="w-code">deletionProtection: false</span> on <CodeNames names={protectedNames} />{' '}
                  in <span className="w-code">{target.configPath}</span>, then deploy:
                </span>
                <CommandLine command={stackCommand('deploy', target)} fill label="Copy command" />
              </li>
              <li>
                <span className="w-quiet">Delete the stack:</span>
                <CommandLine command={stackCommand('delete', target)} fill label="Copy the delete command" />
              </li>
            </ol>
          )}
          {savedSecrets > 0 && (
            <p className="w-quiet r-remove-secrets">
              Each saved secret costs $0.40/month. Delete each with{' '}
              <span className="w-code">{cli(`secret delete <name> --region ${target.region}`)}</span>.
            </p>
          )}
        </Expand>
      </section>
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

function CopyAddress({ url, label, isBig = false }: { url: string; label: string; isBig?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      aria-label={`Copy ${spoken(label)} address`}
      className={isBig ? 'w-big' : undefined}
      icon={copied ? <BiCheck size={15} /> : <BiCopy size={14} />}
      onClick={() =>
        void (async () => {
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            // The address is on screen to select by hand.
          }
        })()
      }
      variant="secondary"
    >
      {/* The icon answers, so the button keeps its width. */}
      Copy
    </Button>
  );
}

/** What a person can ask once Stacktape is in their coding agent: each is a tool the Stacktape MCP server has. */
const AGENT_PROMPTS = (stage: string) => [
  `Deploy my latest changes to ${stage}`,
  `Check ${stage} logs for errors from the last hour`,
  'Run this app locally with Stacktape'
];

/** One example request, copied on a click so it can be pasted into the agent. */
function PromptChip({ prompt }: { prompt: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <li>
      <button
        className={`r-prompt${copied ? ' is-copied' : ''}`}
        onClick={() =>
          void (async () => {
            try {
              await navigator.clipboard.writeText(prompt);
              setCopied(true);
              setTimeout(() => setCopied(false), 1800);
            } catch {
              // The words are on screen to type.
            }
          })()
        }
        title="Copy"
        type="button"
      >
        <span className="r-prompt-text">"{prompt}"</span>
        <span aria-hidden className="r-prompt-copy">
          {copied ? <BiCheck size={14} /> : <BiCopy size={13} />}
        </span>
      </button>
    </li>
  );
}

/**
 * Adding Stacktape to the coding agent picked on the Start step, as a next-step row.
 *
 * The button runs `stacktape mcp add` for that agent: it registers the Stacktape MCP server in the agent's settings
 * for this user. The row says what that gives in the words a person would type to the agent, because "connect" and
 * "MCP server" do not say what changes; the technical part is in the tooltip.
 */
function CodingAgentRow({
  setup,
  stage,
  isBusy,
  isLocked,
  onConnect
}: {
  setup: NonNullable<WizardState['codingAgentSetup']>;
  stage: string;
  isBusy: boolean;
  isLocked: boolean;
  onConnect: () => void;
}) {
  const { label, status, detail, command } = setup;
  const isAdded = status === 'connected';
  return (
    <Row
      action={
        isAdded ? undefined : (
          <Button
            disabled={isLocked}
            isLoading={!isLocked && (isBusy || status === 'running')}
            onClick={onConnect}
            variant="secondary"
          >
            {status === 'failed' ? 'Try again' : `Add to ${label}`}
          </Button>
        )
      }
      description={
        isAdded ? (
          <>{detail} Try asking:</>
        ) : (
          `Once added, ask ${label} to deploy ${stage}, read logs, or delete stacks.`
        )
      }
      icon={<BiBot size={17} />}
      isDone={isAdded}
      label={`Add Stacktape to ${label}`}
      title={
        <>
          {isAdded ? `Stacktape added to ${label}` : `Add Stacktape to ${label}`}
          <InfoTip about={`adding Stacktape to ${label}`} placement="bottom">
            Registers Stacktape's MCP server in your {label} user settings, leaving this repo untouched. Same as{' '}
            <span className="w-code">{command}</span>. {label} only runs tools you allow.
          </InfoTip>
        </>
      }
    >
      {isAdded ? (
        <ul aria-label={`Example prompts for ${label}`} className="r-prompts">
          {AGENT_PROMPTS(stage).map((prompt) => (
            <PromptChip key={prompt} prompt={prompt} />
          ))}
        </ul>
      ) : status === 'failed' ? (
        <Alert tone="danger" title={`Couldn't add Stacktape to ${label}`}>
          {/* What to run by hand is left out: it fails on the same settings file. The button above tries again. */}
          {(detail ?? '').split(' To set it up by hand:', 1)[0]}
        </Alert>
      ) : null}
    </Row>
  );
}
