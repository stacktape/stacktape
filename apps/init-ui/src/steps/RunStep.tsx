import type { StacktapeConfig } from '@stacktape/config';
import { explainFailure } from '@stacktape/console-api/failure-explanations';
import { Alert } from '@stacktape/ui-react/alert';
import { Button, ButtonLink } from '@stacktape/ui-react/button';
import { CopyButton } from '@stacktape/ui-react/copy-button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { ResourceIcon } from '@stacktape/ui-react/resource-icon';
import { Fragment, Suspense, useMemo, useState, type ReactNode } from 'react';
import {
  BiBot,
  BiCheck,
  BiChevronRight,
  BiCodeAlt,
  BiCopy,
  BiData,
  BiInfoCircle,
  BiKey,
  BiLinkExternal
} from 'react-icons/bi';
import { ConsoleOfferCard } from '../components/ConsoleOfferCard';
import { Expand } from '../components/Expand';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { FailureExplanationText, WithCode } from '../components/FailureExplanation';
import { InfoTip } from '../components/InfoTip';
import { Diagram } from '../components/lazy-diagram';
import { PipelineCard } from '../components/PipelineCard';
import { Row } from '../components/RowList';
import { groupedAccount, TargetFacts } from '../components/TargetFacts';
import { resourcesOf, type ConfigResources } from '../config-resources';
import { cli, deletionProtectedResources, quoteArgument, stackCommand } from '../deploy-commands';
import { clock, spokenDuration, type DeployModel } from '../deploy-model';
import { partName } from '../part-names';
import type { SignInRequest, WizardState } from '../session';
import { useMediaQuery } from '../workspace/use-media-query';
import { runnableMigration } from './deploy/MigrationSection';
import { plainList, splitMonthly } from './review-model';
import { aftermathOf, cloudFormationUrl, reachedAws, wasInterrupted, type Aftermath } from './run/aftermath';
import { DeployActivity } from './run/DeployActivity';
import {
  activeOperation,
  deployPercent,
  isDone,
  isRollingBack,
  isUpdate,
  isWorking,
  PART_WORDS,
  partStatuses,
  usualTime,
  type PartStatus
} from './run/run-state';
import {
  configExcerpt,
  environmentOf,
  failureStory,
  failureSummary,
  fixPrompt,
  writtenConfig,
  type ConfigLine
} from './run/failure';
import { useNow } from './run/use-now';
import './run/run.css';

type Services = ReadonlyArray<{ name: string; framework?: string; language?: string }>;

/** "mainDatabase", "app" and "cdn" as a sentence: "mainDatabase, app and cdn". */
const sentence = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** What each part says in the picture's and the list's label: a green dot once it is there, a grey one until then. */
const partLabel = (status: PartStatus) => {
  const text = PART_WORDS[status];
  return text === undefined ? [] : [{ tone: isDone(status) ? ('ok' as const) : ('unknown' as const), text }];
};

/**
 * The parts of the app as the deploy makes them. Wide enough, it is the picture Review showed, filling in; on a phone
 * its labels would be too small to read, so there the parts are a list.
 */
function RunParts({
  resources,
  statuses,
  caption,
  services
}: {
  resources: ConfigResources;
  statuses: Readonly<Record<string, PartStatus>>;
  caption: ReactNode;
  services: Services;
}) {
  const isPhone = useMediaQuery('(max-width: 760px)');
  const isStacked = useMediaQuery('(max-width: 1020px)');
  // The same names Review used ("Postgres database"), so the picture does not change its words between steps.
  // One object per set of names: a new object would lay the picture out again on every progress event.
  const titleKey = JSON.stringify(
    Object.entries(resources).map(([name, resource]) => {
      const part = partName(name, resource, services);
      return [name, `${part.charAt(0).toUpperCase()}${part.slice(1)}`];
    })
  );
  const titles = useMemo(
    () => Object.fromEntries(JSON.parse(titleKey) as Array<[string, string]>) as Record<string, string>,
    [titleKey]
  );

  if (isPhone) {
    return (
      <section aria-label="Parts of your app" className="w-card w-run-diagram r-parts">
        <p className="r-parts-caption">{caption}</p>
        <ul>
          {Object.entries(resources).map(([name, resource]) => (
            <li className={`is-${statuses[name]}`} key={name}>
              <ResourceIcon resourceType={resource.type} size={18} />
              <span className="r-part-name">
                {titles[name]} <span className="r-part-id">{name}</span>
              </span>
              <span className={`r-part-status${isDone(statuses[name]!) ? ' is-done' : ''}`}>
                {isWorking(statuses[name]!) && <Spinner />}
                {PART_WORDS[statuses[name]!]}
              </span>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <section aria-label="Diagram" className="w-card w-run-diagram">
      <p className="w-run-parts">{caption}</p>
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        }
      >
        <Diagram
          ariaLabel="Diagram of what the deploy is creating"
          config={{ resources } as unknown as StacktapeConfig}
          hint=""
          initialZoom={isStacked ? 1 : 1.1}
          // The same picture as Review, without layer switches.
          layerChoices={[]}
          bastionTunnels
          minLabelSize={11.5}
          {...(isStacked ? { framePadding: 24 } : {})}
          resourceProgress={Object.fromEntries(
            Object.entries(statuses).map(([name, status]) => [
              name,
              isWorking(status) ? 'creating' : status === 'waiting' || status === 'removed' ? 'pending' : 'ready'
            ])
          )}
          resourceTitles={titles}
          statuses={Object.fromEntries(Object.entries(statuses).map(([name, status]) => [name, partLabel(status)]))}
          style={{ width: '100%', height: '100%' }}
        />
      </Suspense>
    </section>
  );
}

/** The stack a deploy goes to, by the name AWS shows. */
const stackNameOf = (state: WizardState, stage: string) =>
  state.deployTarget?.stackName ?? `${state.projectName}-${stage}`;

const stackTarget = (state: WizardState) => ({
  configPath: state.configFile?.filename ?? 'stacktape.yml',
  projectName: state.projectName,
  stage: state.deployment!.stage,
  region: state.deployment!.region,
  awsAccount: state.awsAccount,
  profile: state.awsProfiles?.selected
});

function StackLink({ state, children }: { state: WizardState; children: ReactNode }) {
  const { stage, region } = state.deployment!;
  return (
    <ButtonLink
      href={cloudFormationUrl(stackNameOf(state, stage), region)}
      icon={<BiLinkExternal size={14} />}
      iconPosition="end"
      rel="noreferrer"
      target="_blank"
      variant="secondary"
    >
      {children}
    </ButtonLink>
  );
}

/** A command with what it is for, over it. */
function LabelledCommand({ label, command, copyLabel }: { label: ReactNode; command: string; copyLabel: string }) {
  return (
    <div className="r-command">
      <p>{label}</p>
      <CommandLine command={command} fill label={copyLabel} />
    </div>
  );
}

/**
 * `stacktape init` ended while its deploy ran. Before CloudFormation started that ends the deploy; after it, AWS goes
 * on by itself, and the page can only say where to look and what to run.
 */
function StoppedDeploy({ state, model, update }: { state: WizardState; model: DeployModel; update: boolean }) {
  const target = stackTarget(state);
  const onAws = reachedAws(model);
  return (
    <>
      <p className="r-stopped-text">
        {onAws ? (
          <>
            AWS is still {update ? 'updating' : 'creating'}{' '}
            <span className="w-code">{stackNameOf(state, target.stage)}</span> by itself. What it creates is billed, and
            this page cannot see how it goes.
          </>
        ) : update ? (
          `Nothing changed on AWS. ${target.stage} runs the version from before.`
        ) : (
          'Nothing was created on AWS.'
        )}
      </p>
      {onAws && (
        <div className="r-stopped-link">
          <StackLink state={state}>Watch it in the AWS console</StackLink>
        </div>
      )}
      <LabelledCommand
        command={stackCommand('deploy', target)}
        copyLabel="Copy the deploy command"
        label={onAws ? 'When AWS is done, finish the deploy:' : 'Deploy again from your project’s folder:'}
      />
      {onAws && !update && (
        <LabelledCommand
          command={stackCommand('delete', target)}
          copyLabel="Copy the delete command"
          label="Or delete everything it created:"
        />
      )}
    </>
  );
}

/**
 * A deploy in progress, or one that has just been repaired and is running again.
 *
 * The diagram Review showed fills in on the left as AWS creates each part. The right leads with what is happening now
 * and the time against the usual, then every step of the deploy (each phase, what it did, each AWS resource by part of
 * the app), with the log one tab away. On a phone the progress comes first and the parts after it.
 */
export function DeployingStep({
  state,
  model,
  isStopped
}: {
  state: WizardState;
  model: DeployModel;
  /** `stacktape init` has ended: nothing on the page moves any more. */
  isStopped: boolean;
}) {
  const deployment = state.deployment!;
  const resources = resourcesOf(state);
  const services = state.facts?.services ?? [];
  const names = Object.keys(resources);
  const update = isUpdate(state, model);
  const repairing = deployment.status === 'repairing';
  const rollingBack = isRollingBack(model);
  const agent = state.agents?.find((option) => option.id === state.choice?.agentId);
  const agentName = agent === undefined || agent.id === 'none' ? 'The agent' : agent.label;

  // The first attempt's stack goes while the agent looks for the cause, whether or not AWS has reported that yet.
  const seen = partStatuses(model, resources, deployment.status, update);
  const statuses =
    repairing && !update
      ? Object.fromEntries(
          names.map((name) => [name, seen[name] === 'waiting' ? ('waiting' as const) : ('removed' as const)])
        )
      : seen;
  const startedAt = deployment.startedAt ?? (deployment.events[0] as { ts?: string } | undefined)?.ts;
  const now = useNow(!isStopped);
  const elapsed = startedAt === undefined ? undefined : Math.max(0, now - Date.parse(startedAt));
  const usual = usualTime(
    resources,
    update,
    Object.values(resources).some((resource) => resource.properties?.releaseCommand !== undefined)
  );
  const isLate = elapsed !== undefined && elapsed > usual.overMinutes * 60_000;
  const operation = repairing
    ? { title: `${agentName} is looking for the cause`, detail: state.timeline.at(-1)?.label }
    : activeOperation({ model, resources, statuses, services, update });
  const cloudformation = model.cloudformation;
  const identity = state.awsIdentity;

  const ready = names.filter((name) => statuses[name] === 'ready').length;
  const caption = isStopped ? (
    'Last seen'
  ) : rollingBack || repairing ? (
    'The first attempt failed'
  ) : update ? (
    'Your app keeps running'
  ) : (
    <>
      <strong>
        {ready} of {names.length}
      </strong>{' '}
      {names.length === 1 ? 'part' : 'parts'} of your app ready
    </>
  );

  return (
    <div
      className={`w-workspace w-run r-run w-enter${isStopped ? ' is-stopped' : ''}`}
      data-deploy-phase={model.current?.id}
    >
      <div className="w-pane">
        <header className="w-run-head">
          <h1 className="w-title">
            {isStopped
              ? `${cli('init')} was stopped`
              : repairing
                ? 'Fixing what went wrong'
                : `${update ? 'Updating' : 'Deploying to'} ${deployment.stage}`}
          </h1>
          {repairing && !isStopped ? (
            <p className="w-lede">The first attempt failed. {agentName} is reading your code again to find out why.</p>
          ) : (
            <TargetFacts
              className="w-lede"
              facts={[
                identity?.available === true && { label: 'AWS account', value: groupedAccount(identity.accountId) },
                { label: 'Region', value: deployment.region },
                { label: 'Stage', value: deployment.stage }
              ]}
            />
          )}
        </header>
        <RunParts caption={caption} resources={resources} services={services} statuses={statuses} />
      </div>
      <aside aria-label="Deploy progress" className="w-card w-run-side r-side">
        {isStopped ? (
          <div aria-live="polite" className="w-run-now">
            <p className="w-run-op">
              {reachedAws(model) ? 'The deploy goes on without this page' : 'The deploy stopped'}
              {elapsed === undefined ? '' : ` after ${clock(elapsed)}`}
            </p>
            <StoppedDeploy model={model} state={state} update={update} />
          </div>
        ) : (
          <div className="w-run-now">
            {/* A fixed height whatever the words: they change every few seconds, and the progress under them stays put. */}
            <div className="w-run-what">
              <p aria-live="polite" className="w-run-op" title={operation.title}>
                {operation.title}
              </p>
              <p className="w-run-op-detail" title={operation.detail}>
                {operation.detail}
              </p>
            </div>
            <p className="w-run-time">
              <strong>{elapsed === undefined ? '—' : clock(elapsed)}</strong> elapsed
              {repairing || rollingBack
                ? ''
                : isLate
                  ? ` · longer than the usual ${usual.words}`
                  : ` · usually ${usual.words}`}
            </p>
            <div className="w-run-progress">
              <progress
                aria-label="Deploy progress"
                className={`w-run-meter${repairing || rollingBack ? ' is-failed' : ''}`}
                max={100}
                value={Math.max(2, deployPercent(model, resources, now, update))}
              />
              <p className="w-run-count">
                {cloudformation === undefined || cloudformation.total === 0
                  ? 'AWS resources: not started yet'
                  : `${cloudformation.completed} of ${cloudformation.total} AWS resources${rollingBack ? ' removed' : ''}`}
                <InfoTip about="AWS resources">
                  Each part of your app is several AWS resources: the service, its log group, its permissions and so on.
                  This counts those. The steps below list each one.
                </InfoTip>
              </p>
            </div>
          </div>
        )}
        <DeployActivity context={{ resources, services }} live={!isStopped} model={model} />
        {!isStopped && (
          <p className="w-run-tab">
            <BiInfoCircle aria-hidden size={14} />
            <span>
              You can close this tab. Keep <span className="w-code">{cli('init')}</span> running in your terminal until
              the deploy ends.
            </span>
            <InfoTip about="stopping the deploy">
              Ctrl+C in that terminal stops it only until AWS starts creating resources. After that, AWS finishes or
              undoes the deploy by itself.
            </InfoTip>
          </p>
        )}
      </aside>
    </div>
  );
}

const isFrontend = (type: string | undefined) => type === 'hosting-bucket' || (type?.endsWith('-web') ?? false);
const isApi = (type: string | undefined) =>
  type === 'web-service' || type === 'http-api-gateway' || type === 'function' || type === 'application-load-balancer';

export type Address = { resourceName: string; url: string; label: string; action: string };

/** A label inside a sentence: "the site", "the API", "the adminPanel". */
const spoken = (label: string) => (label === 'App' || label === 'Site' ? label.toLowerCase() : label);

/**
 * Which deployed address is which, and the words for opening it: one address is the app; of several, the site people
 * open comes first, then the API it calls. Two of the same kind go by their names in the file.
 */
export const addressLabels = (
  urls: ReadonlyArray<{ resourceName: string; url: string }>,
  resources: ConfigResources
): Address[] => {
  const ordered = urls.toSorted(
    (left, right) =>
      Number(isFrontend(resources[right.resourceName]?.type)) - Number(isFrontend(resources[left.resourceName]?.type))
  );
  const kinds = ordered.map((entry) => {
    const type = resources[entry.resourceName]?.type;
    return ordered.length === 1 ? 'App' : isFrontend(type) ? 'Site' : isApi(type) ? 'API' : entry.resourceName;
  });
  return ordered.map((entry, index) => {
    const kind = kinds[index]!;
    const label = kinds.filter((other) => other === kind).length > 1 ? entry.resourceName : kind;
    return {
      resourceName: entry.resourceName,
      url: entry.url,
      label,
      action: `Open ${spoken(label)}`
    };
  });
};

/**
 * A migration the person said they run themselves, so the new database has no tables yet: its command, the variable
 * the app reads the address from, and the database.
 */
export const pendingMigration = (
  state: WizardState
): { command: string; database?: string; variable?: string } | undefined => {
  const runnable = (state.composition?.gaps ?? []).map(runnableMigration).find((entry) => entry !== undefined);
  const decision = state.facts?.decisions.find((entry) => entry.kind === 'migration-timing-unknown');
  const isSelf = decision?.chosen === 'manual' || (decision === undefined && runnable !== undefined);
  const command = runnable?.command ?? decision?.parameters.command;
  if (!isSelf || typeof command !== 'string') return undefined;
  const resources = resourcesOf(state);
  const database = Object.entries(resources).find(([, resource]) => resource.type === 'relational-database')?.[0];
  if (database === undefined) return { command };
  const variable = Object.values(resources)
    .flatMap((resource) => environmentOf(resource))
    .find(
      ([, value]) => typeof value === 'string' && value.includes(`${database}`) && value.includes('connectionString')
    );
  return { command, database, ...(variable === undefined ? {} : { variable: variable[0] }) };
};

/** The deploy worked: the running app first, then what to do with it. */
export function LiveStep({
  state,
  model,
  busy,
  isStopped,
  onPipeline,
  onConnectCodingAgent,
  onRecheck,
  onSignIn,
  onConsoleConnection
}: {
  state: WizardState;
  model: DeployModel;
  busy: string | undefined;
  /** `stacktape init` has ended. The app is live either way; only what the page would ask of it is off. */
  isStopped: boolean;
  onPipeline: (stage: string, region: string) => void;
  onConnectCodingAgent: () => void;
  onRecheck: () => void;
  onSignIn: (request: SignInRequest) => Promise<WizardState>;
  onConsoleConnection: (action: 'connect' | 'dismiss') => Promise<WizardState | undefined>;
}) {
  const deployment = state.deployment!;
  const resources = resourcesOf(state);
  const addresses = addressLabels(deployment.urls ?? [], resources);
  const primary = addresses[0];
  const events = deployment.events as Array<{ ts?: string }>;
  const elapsed = Date.parse(events.at(-1)?.ts ?? '') - Date.parse(deployment.startedAt ?? events[0]?.ts ?? '');
  const price = state.composition?.price;
  const monthly = price === undefined ? undefined : splitMonthly(price.monthly);
  const target = stackTarget(state);
  const stageUrl = `${state.consoleUrl ?? 'https://console.stacktape.com'}/projects/${state.projectName}/${deployment.stage}/overview`;
  const hasDatabase = Object.values(resources).some((resource) => resource.type === 'relational-database');
  const repaired = (deployment.repairs ?? [])
    .filter((repair) => repair.applied)
    .flatMap((repair) => repair.changedResources ?? []);
  // `stacktape delete` refuses a stack with a protected resource, so the removal says what to change first.
  const protectedNames = deletionProtectedResources(resources, deployment.stage);
  const [showRemoval, setShowRemoval] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const identity = state.awsIdentity;
  const changed = model.resources.filter((resource) => resource.status === 'complete' && resource.action !== 'DELETE');
  const migration = pendingMigration(state);
  const leftOut = state.dismissedSecrets ?? [];
  const hasSavedSecrets = (state.secrets?.set.length ?? 0) > 0;

  return (
    <div className="w-enter">
      <section aria-label="Live" className="w-card w-live">
        <h1 className="w-title w-live-title">
          <span aria-hidden className="w-live-dot" />
          {primary === undefined
            ? `${state.projectName} is deployed`
            : migration === undefined
              ? 'Your app is live'
              : 'Your app is deployed'}
        </h1>
        {primary === undefined ? (
          <p className="w-live-note">Everything was created. None of it has a public address.</p>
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
        {repaired.length > 0 && (
          <p className="w-live-note">
            The first attempt failed, so we changed {sentence(repaired)} and deployed again. The file in your project is
            the version that is live.
          </p>
        )}
        <dl className="r-facts">
          {[
            identity?.available === true && { label: 'AWS account', value: groupedAccount(identity.accountId) },
            { label: 'Region', value: deployment.region },
            { label: 'Stage', value: deployment.stage },
            monthly?.amount !== undefined && {
              label: 'Estimated cost',
              value: (
                <>
                  {monthly.amount}/month{monthly.usage ? ' + usage' : ''}
                  <InfoTip about="the price">
                    AWS list prices in {deployment.region}, for what runs all month.
                    {monthly.usage ? ' Traffic, requests and storage are billed on top, by use.' : ''}
                  </InfoTip>
                </>
              )
            },
            elapsed > 0 && { label: 'Deployed in', value: spokenDuration(elapsed) }
          ]
            .filter((fact) => fact !== false)
            .map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
        </dl>
        <div className="r-live-details">
          <button
            aria-controls="deploy-details"
            aria-expanded={showDetails}
            className="w-disclosure"
            onClick={() => setShowDetails(!showDetails)}
            type="button"
          >
            <BiChevronRight aria-hidden className="w-chevron" size={16} />
            Deploy details
            <span className="r-live-details-summary">
              {changed.length > 0
                ? `${changed.length} AWS ${changed.length === 1 ? 'resource' : 'resources'} ${isUpdate(state, model) ? 'changed' : 'created'}`
                : 'Steps and log'}
            </span>
          </button>
          <Expand id="deploy-details" isOpen={showDetails}>
            <DeployActivity
              className="is-inline"
              context={{ resources, services: state.facts?.services ?? [] }}
              initiallyOpen={['DEPLOY']}
              live={false}
              model={model}
            />
          </Expand>
        </div>
      </section>

      <h2 className="w-next-title">Next steps</h2>
      <ul className="w-card w-next">
        {migration !== undefined && (
          <Row
            description={
              <>
                The new database is empty until you run <span className="w-code">{migration.command}</span> against it.
              </>
            }
            icon={<BiData size={17} />}
            label="Run your migrations"
            title="Run your migrations first"
          >
            {migration.database !== undefined && (
              <>
                <LabelledCommand
                  command={databaseAddressCommand(migration.database, target)}
                  copyLabel="Copy the command that prints the database address"
                  label="Get the database address:"
                />
                <LabelledCommand
                  command={`${migration.variable ?? 'DATABASE_URL'}="<database address>" ${migration.command}`}
                  copyLabel="Copy the migration command"
                  label="Run the migrations with it:"
                />
              </>
            )}
          </Row>
        )}
        {leftOut.length > 0 && (
          <Row
            description={
              <>
                {withCodeNames(leftOut)} {leftOut.length === 1 ? 'is' : 'are'} not set on AWS. If your app needs{' '}
                {leftOut.length === 1 ? 'it' : 'one'}, add it to <span className="w-code">{target.configPath}</span> and
                deploy again.
              </>
            }
            icon={<BiKey size={17} />}
            title={leftOut.length === 1 ? 'A secret you left out' : `${leftOut.length} secrets you left out`}
          />
        )}
        <Row
          description={`Change your code, then run the same deploy. It updates ${deployment.stage} in place.`}
          icon={<BiCodeAlt size={17} />}
          title="Ship a change"
        >
          <CommandLine command={stackCommand('deploy', target)} fill label="Copy the deploy command" />
        </Row>
      </ul>

      <h2 className="w-next-title w-next-optional">
        Optional
        <span>
          {isStopped ? (
            <>
              <span className="w-code">{cli('init')}</span> was stopped, so these are off. Your app keeps running.
            </>
          ) : (
            <>
              Your app works without these. They need <span className="w-code">{cli('init')}</span> running in your
              terminal; when you are done here, you can stop it.
            </>
          )}
        </span>
      </h2>
      <ul className="w-card w-next">
        <ConsoleOfferCard
          isLocked={isStopped}
          isRechecking={busy === 'recheck'}
          monthly={monthly?.amount === undefined ? undefined : `${monthly.amount}/month`}
          onConnect={() => onConsoleConnection('connect')}
          onDismiss={() => void onConsoleConnection('dismiss')}
          onRecheck={onRecheck}
          onSignIn={onSignIn}
          stage={deployment.stage}
          stageUrl={stageUrl}
          state={{
            ...state,
            consoleConnection: state.consoleConnection ?? { status: 'linked' }
          }}
        />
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
            onWrite={onPipeline}
            region={deployment.region}
            stage={deployment.stage}
            state={state}
          />
        )}
      </ul>

      <section aria-label="Manage this deployment" className="w-manage">
        <div className="w-manage-head">
          <div>
            <h2 className="w-manage-title">Remove this deployment</h2>
            <p className="w-quiet">
              Deletes everything this deploy created{hasDatabase ? ', including the database and its data' : ''}. Your
              code{hasSavedSecrets ? ',' : ' and'} <span className="w-code">{target.configPath}</span>
              {hasSavedSecrets ? ' and the secrets you saved' : ''} stay.
              {protectedNames.length > 0 && (
                <>
                  {' '}
                  Deletion protection is on for {plainList(protectedNames)}, so{' '}
                  <span className="w-code">stacktape delete</span> refuses until you turn it off.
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
            <CommandLine command={stackCommand('delete', target)} fill label="Copy the delete command" />
          ) : (
            <ol className="w-manage-steps">
              <li>
                <span className="w-quiet">
                  In <span className="w-code">{target.configPath}</span>, set{' '}
                  <span className="w-code">deletionProtection: false</span> on {plainList(protectedNames)}, then deploy:
                </span>
                <CommandLine command={stackCommand('deploy', target)} fill label="Copy the deploy command" />
              </li>
              <li>
                <span className="w-quiet">Delete the stack:</span>
                <CommandLine command={stackCommand('delete', target)} fill label="Copy the delete command" />
              </li>
            </ol>
          )}
        </Expand>
      </section>
    </div>
  );
}

/** The command that prints a deployed database's address, with its password. */
const databaseAddressCommand = (
  database: string,
  target: {
    projectName: string;
    stage: string;
    region: string;
    awsAccount?: string | undefined;
    profile?: string | undefined;
  }
) =>
  cli(
    `param get ${database} connectionString --show-secrets --project ${target.projectName} --stage ${target.stage} --region ${target.region}${target.profile === undefined ? '' : ` --profile ${quoteArgument(target.profile)}`}${target.awsAccount === undefined ? '' : ` --aws-account ${quoteArgument(target.awsAccount)}`}`
  );

/** Names as code in a sentence: "`A`, `B` and `C`". */
const withCodeNames = (names: readonly string[]): ReactNode =>
  names.map((name, index) => (
    <Fragment key={name}>
      {index === 0 ? '' : index === names.length - 1 ? ' and ' : ', '}
      <span className="w-code">{name}</span>
    </Fragment>
  ));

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
      aria-label={`Copy the ${spoken(label)} address`}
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
      {copied ? 'Copied' : 'Copy'}
    </Button>
  );
}

/** What a person can ask once Stacktape is in their coding agent: each is a tool the Stacktape MCP server has. */
const AGENT_PROMPTS = (stage: string) => [
  `Deploy my latest changes to ${stage}`,
  `Show me the errors in the ${stage} logs from the last hour`,
  'Run this app on my machine'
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
        <span className="r-prompt-text">“{prompt}”</span>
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
 * "MCP server" do not say what changes; the technical part is in the tooltip and the small print.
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
  const prompts = (
    <ul aria-label={`Things to ask ${label}`} className="r-prompts">
      {AGENT_PROMPTS(stage).map((prompt) => (
        <PromptChip key={prompt} prompt={prompt} />
      ))}
    </ul>
  );
  const title = (
    <span className="inline-flex items-center gap-1.5">
      Use Stacktape from {label}
      <InfoTip about={`adding Stacktape to ${label}`}>
        Adds the Stacktape MCP server to {label}’s settings for your user, the same as running{' '}
        <span className="w-code">{command}</span>. {label} can then run Stacktape commands, read your logs and search
        the docs.
      </InfoTip>
    </span>
  );
  if (status === 'connected') {
    return (
      <Row
        description={<>{detail} Then ask it, for example:</>}
        icon={<BiBot size={17} />}
        label={`Use Stacktape from ${label}`}
        title={
          <span className="inline-flex items-center gap-2">
            {title}
            <span className="w-saved">
              <BiCheck aria-hidden size={16} /> Added
            </span>
          </span>
        }
      >
        {prompts}
      </Row>
    );
  }
  return (
    <Row
      action={
        <Button
          disabled={isLocked}
          isLoading={!isLocked && (isBusy || status === 'running')}
          onClick={onConnect}
          variant="secondary"
        >
          {status === 'failed' ? 'Try again' : `Add to ${label}`}
        </Button>
      }
      description={`Gives ${label} the Stacktape commands, so you can ask it things like:`}
      icon={<BiBot size={17} />}
      label={`Use Stacktape from ${label}`}
      title={title}
    >
      {prompts}
      {status === 'failed' ? (
        <Alert tone="danger" title={`Stacktape was not added to ${label}`}>
          {/* What to run by hand is left out: it fails on the same settings file. The button above tries again. */}
          {(detail ?? '').split(' To set it up by hand:', 1)[0]}
        </Alert>
      ) : (
        <p className="r-prompts-note">
          Changes {label}’s settings for your user, not this repository. {label} asks you before it changes anything on
          AWS.
        </p>
      )}
    </Row>
  );
}

/** Failures of the account or the network around the deploy, which no change to the code fixes. */
const ACCOUNT_FAILURES = new Set([
  'aws-credentials-expired',
  'aws-access-denied',
  'aws-quota',
  'docker-hub-rate-limit'
]);

/** What stopped, as the page's title. */
const failedTitle = (deployment: NonNullable<WizardState['deployment']>, model: DeployModel, aftermath: Aftermath) => {
  if (wasInterrupted(deployment)) return 'The deploy was stopped';
  if (aftermath === 'live') return `${deployment.stage} is deployed, but a later step failed`;
  const failed = model.phases.find((phase) => phase.status === 'failed')?.id;
  return failed === 'BUILD_AND_PACKAGE'
    ? 'The build failed'
    : failed === 'UPLOAD'
      ? 'The upload to AWS failed'
      : `The deploy to ${deployment.stage} failed`;
};

/** What the failed deploy leaves on AWS, and whether that costs anything. */
const aftermathText = (aftermath: Aftermath, stage: string, update: boolean): string => {
  switch (aftermath) {
    case 'nothing':
      return update
        ? `Nothing changed on AWS. ${stage} still runs the version from before.`
        : 'Nothing was created on AWS, so there is nothing to pay for.';
    case 'removed':
      return 'AWS deletes everything this deploy created, so nothing stays running or billed.';
    case 'restored':
      return `AWS puts ${stage} back to the version that was running. Your app keeps running.`;
    case 'kept':
      return 'What this attempt created is kept for the next one, and billed until you deploy again or remove it.';
    case 'live':
      return 'The new version is running. Nothing was undone.';
    case 'unknown':
      return 'AWS may still be working on it by itself, and what it created is billed. Check the stack before you deploy again.';
  }
};

/** The deploy stopped: what happened and why, the fix for this project as a heading, and the way to try again. */
export function DeployFailedStep({
  state,
  model,
  busy,
  isStopped,
  onDeployAgain,
  onBackToFile
}: {
  state: WizardState;
  model: DeployModel;
  busy: string | undefined;
  /** `stacktape init` has ended, so the next deploy starts from the terminal. */
  isStopped: boolean;
  onDeployAgain: () => void;
  onBackToFile: () => void;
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
  const explained = explainFailure(message);
  const [showError, setShowError] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const update = isUpdate(state, model);
  const aftermath = aftermathOf(deployment, model, update);
  const interrupted = wasInterrupted(deployment);
  const isAboutCode = !interrupted && !explained.some(({ id }) => ACCOUNT_FAILURES.has(id));
  const repairs = deployment.repairs ?? [];
  const applied = repairs.filter((repair) => repair.applied).length;
  /** What the agent changed in the file to fix it, waiting for this screen's Deploy again. */
  const agentFix = repairs.at(-1)?.needsApproval === true ? (repairs.at(-1)!.changedResources ?? []) : undefined;
  const agent = state.agents?.find((option) => option.id === state.choice?.agentId);
  const agentName = agent === undefined || agent.id === 'none' ? 'your coding agent' : agent.label;
  const excerpt =
    agentFix !== undefined
      ? configExcerpt(writtenConfig(state), agentFix.slice(0, 1))
      : story === undefined
        ? undefined
        : configExcerpt(writtenConfig(state), [story.variable, story.part]);
  // The last attempt's stack is still going away: a deploy has to wait for it.
  const isAwsBusy =
    state.deployTarget?.status === 'blocked' && (state.deployTarget.stackStatus ?? '').endsWith('IN_PROGRESS');

  return (
    <div className="w-enter">
      <header className="w-hero">
        <h1 className="w-title">
          {story === undefined ? (
            failedTitle(deployment, model, aftermath)
          ) : (
            <>
              <span className="w-title-code">{story.part}</span> did not start on AWS
            </>
          )}
        </h1>
        <p className="w-lede">
          {aftermathText(aftermath, deployment.stage, update)}
          {aftermath === 'removed' && (state.secrets?.set.length ?? 0) > 0
            ? ' The secrets you saved stay, at $0.40 a month each.'
            : ''}
        </p>
        {aftermath === 'unknown' && (
          <div className="r-stopped-link">
            <StackLink state={state}>Open the stack in the AWS console</StackLink>
          </div>
        )}
      </header>
      {!interrupted && (
        <dl className="w-card w-fail">
          <div className="w-fail-row is-cause">
            <dt>What happened</dt>
            <dd>
              {story !== undefined ? (
                <WithCode text={story.happened} />
              ) : explained[0] !== undefined ? (
                <FailureExplanationText explanations={explained.slice(0, 1)} part="cause" />
              ) : (
                <span className="line-clamp-3 whitespace-pre-wrap">{failureSummary(message)}</span>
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
          <div className="w-fail-more">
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
          </div>
        </dl>
      )}

      {(isAboutCode || explained.length > 0) && !interrupted && (
        <section aria-label="The fix" className="w-card w-fix">
          <p className="w-fix-label">The fix</p>
          {agentFix !== undefined ? (
            <>
              <h2 className="w-fix-title">
                {capitalize(agentName)} changed{' '}
                {agentFix.length === 0 ? (
                  <span className="w-title-code">{configPath}</span>
                ) : (
                  <>
                    {withCodeNames(agentFix)} in {configPath}
                  </>
                )}
              </h2>
              <p className="w-fix-text">Deploy again to try it.</p>
            </>
          ) : story !== undefined ? (
            <>
              <h2 className="w-fix-title">
                <WithCode text={story.fix} />
              </h2>
              {story.location !== undefined && <p className="w-fix-location">{story.location}</p>}
              <p className="w-fix-text">
                <WithCode text={story.fixDetail} />
              </p>
            </>
          ) : explained.length > 0 ? (
            <div className="w-fix-text is-lead">
              <FailureExplanationText explanations={explained} part="action" />
            </div>
          ) : (
            <h2 className="w-fix-title">Let {agentName} find the cause</h2>
          )}
          {excerpt !== undefined && <ConfigLines filename={configPath} lines={excerpt} />}
          {isAboutCode && (
            <div className="w-fix-actions">
              {agentFix === undefined && (
                <CopyButton
                  ariaLabel={`Copy a prompt for ${agentName}`}
                  copiedLabel="Copied. Paste it into your agent"
                  label={`Copy a prompt for ${agentName}`}
                  value={fixPrompt({ state, message, story, explained, configPath })}
                  variant="primary"
                />
              )}
              {!isStopped && (
                <button className="w-link w-small" onClick={onBackToFile} type="button">
                  {agentFix === undefined ? 'Edit' : 'Open'} {configPath}
                </button>
              )}
            </div>
          )}
          {repairs.length > 0 && agentFix === undefined && (
            <p className="w-quiet">
              {applied > 0
                ? `${capitalize(agentName)} already changed ${configPath} ${applied === 1 ? 'once' : `${applied} times`} and deployed again. It still failed.`
                : `${capitalize(agentName)} read the code again and found nothing to change in ${configPath}.`}
            </p>
          )}
        </section>
      )}

      {isStopped ? (
        <div className="r-after-fix">
          <LabelledCommand
            command={stackCommand('deploy', target)}
            copyLabel="Copy the deploy command"
            label={`${cli('init')} was stopped. Deploy again from your project’s folder:`}
          />
        </div>
      ) : (
        <>
          {isAwsBusy && (
            <Alert className="r-after-fix" tone="warning" title="AWS is still working on the last attempt">
              Deploy again when it is done, usually in a few minutes.
            </Alert>
          )}
          <div className="w-actions">
            <Button
              className="w-big"
              isLoading={busy === 'deploy'}
              onClick={onDeployAgain}
              variant={isAboutCode && agentFix === undefined ? 'secondary' : 'primary'}
            >
              Deploy again
            </Button>
            {isAboutCode && agentFix === undefined && (
              <span className="w-quiet">After your change. It reads your code and {configPath} again.</span>
            )}
          </div>
        </>
      )}
      {deployment.keptPartialProgress === true && (
        <section className="mt-8">
          <h2 className="w-section-title">Or put the stack back</h2>
          <CommandLine command={stackCommand('stack recover', target)} fill label="Copy the recover command" />
        </section>
      )}
    </div>
  );
}

const capitalize = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** A few lines of the configuration with the ones that matter marked, so the fix and its place are read together. */
function ConfigLines({ filename, lines }: { filename: string; lines: ConfigLine[] }) {
  return (
    <figure className="r-lines">
      <figcaption>{filename}</figcaption>
      <pre>
        {lines.map((line) => (
          <span className={line.isMarked ? 'is-marked' : undefined} key={line.number}>
            <span aria-hidden className="r-lines-number">
              {line.number}
            </span>
            {line.text}
            {'\n'}
          </span>
        ))}
      </pre>
    </figure>
  );
}
