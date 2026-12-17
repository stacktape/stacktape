import { ResourceShape } from '@stacktape/ui-react/resource-shape';
import { useState, type ReactNode } from 'react';
import { BiChevronRight, BiNetworkChart } from 'react-icons/bi';
import type { ConfigResources } from '../../config-resources';
import {
  clock,
  CONNECT_PHASE,
  groupResources,
  SHARED_GROUP,
  spokenDuration,
  type DeployModel,
  type DeployPhase,
  type DeployResource,
  type DeployStep,
  type ResourceGroup,
  type StepStatus
} from '../../deploy-model';
import { Expand } from '../../components/Expand';
import { partName, resourceOrder } from '../../part-names';
import { awsTypeDescription, awsTypeName } from './aws-types';
import { phaseWork, type PartWork } from './phase-parts';
import { partStatuses, PART_WORDS, type PartStatus } from './run-state';
import { useNow } from './use-now';

export type RunContext = {
  resources: ConfigResources;
  services: ReadonlyArray<{ name: string; framework?: string; language?: string }>;
  /** The deploy changes an app that already runs. Without it, what AWS reports says so. */
  isUpdate?: boolean;
};

const NONE: readonly string[] = [];

/**
 * Where a step is, in the marks of the wizard's own progress path (`StepPath`): done is filled with a check, the one
 * running is a ring with a dot and a soft halo, what waits is an empty ring, and a failure is filled red with a cross.
 * Small, inside a step, the same without the circle: a check, a dot, a cross.
 */
export function StatusMark({ status, size = 'normal' }: { status: StepStatus | 'removed'; size?: 'normal' | 'small' }) {
  return (
    <span aria-hidden className={`r-mark is-${status} is-${size}`}>
      {status === 'done' || status === 'removed' ? (
        <svg viewBox="0 0 12 12">
          <path d="M2.5 6.2l2.3 2.3 4.7-5" />
        </svg>
      ) : status === 'failed' ? (
        <svg viewBox="0 0 12 12">
          <path d="M3.6 3.6l4.8 4.8M8.4 3.6l-4.8 4.8" />
        </svg>
      ) : null}
    </span>
  );
}

/** How long something took, or how long it has been running, for the time column. */
const timeText = (startedAt: number | undefined, endedAt: number | undefined, running: boolean, now: number) => {
  if (startedAt === undefined) return '';
  if (running) return clock(now - startedAt);
  return endedAt === undefined ? '' : spokenDuration(endedAt - startedAt);
};

const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** A job that is no part of the app, in words. */
const JOB_NAMES: Readonly<Record<string, string>> = { 'shared-layer': 'Code your functions share' };

/**
 * Every step of the deploy: the phases in order, each with what it did, and the AWS resources by the part of the app
 * they belong to. The phase running now is open and the finished ones fold to one line with their time, so a deploy
 * in progress reads top to bottom as "done, done, this, then that"; each can be opened to see what it did.
 */
export function DeploySteps({
  model,
  context,
  live,
  failed = false,
  failedPart,
  initiallyOpen = NONE
}: {
  model: DeployModel;
  context: RunContext;
  /** The deploy is running: the open phase follows it and the times tick. */
  live: boolean;
  failed?: boolean;
  /** The part of the app that failed, when the error says: the others only stopped with it. */
  failedPart?: string | undefined;
  /** Phases open from the start on a finished deploy. */
  initiallyOpen?: readonly string[];
}) {
  const now = useNow(live);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  // Connecting the AWS account comes before the CLI's own phases, and is not one of them.
  const deployPhases = model.phases.filter((phase) => phase.id !== CONNECT_PHASE);
  const hasStarted = deployPhases.some((phase) => phase.status !== 'pending');
  const isConnecting = model.phases.some((phase) => phase.id === CONNECT_PHASE && phase.status === 'running');

  return (
    <ol aria-label="Deploy steps" className="r-phases">
      {model.phases.length === 0 && (
        <li className="r-phase is-running">
          <div className="r-phase-head is-static">
            <StatusMark status="running" />
            <span className="r-phase-label">Starting deploy</span>
          </div>
        </li>
      )}
      {model.phases.map((listed) => {
        // Before the CLI reports its first phase it is on the first one.
        const phase =
          live && !hasStarted && !isConnecting && listed === deployPhases[0]
            ? { ...listed, status: 'running' as const }
            : listed;
        const isOpen =
          listed.status !== 'pending' &&
          (opened[phase.id] ??
            (live
              ? phase.status === 'running' || phase.status === 'failed'
              : initiallyOpen.includes(phase.id) || phase.status === 'failed'));
        const isDeploy = phase.id === 'DEPLOY';
        const cloudformation = isDeploy ? model.cloudformation : undefined;
        // One step with nothing inside it: its line, its time, no body to open.
        if (phase.id === CONNECT_PHASE) {
          return (
            <li className={`r-phase is-${phase.status}`} data-phase={phase.id} key={phase.id}>
              <div className="r-phase-head is-static">
                <PhaseHeadContent cloudformation={undefined} live={live} now={now} phase={phase} />
              </div>
            </li>
          );
        }
        return (
          <li className={`r-phase is-${phase.status}${isOpen ? ' is-open' : ''}`} data-phase={phase.id} key={phase.id}>
            <button
              aria-expanded={listed.status === 'pending' ? undefined : isOpen}
              className="r-phase-head"
              disabled={listed.status === 'pending'}
              onClick={() => setOpened({ ...opened, [phase.id]: !isOpen })}
              type="button"
            >
              <PhaseHeadContent cloudformation={cloudformation} live={live} now={now} phase={phase} />
              {listed.status !== 'pending' && <BiChevronRight aria-hidden className="r-chevron" size={18} />}
            </button>
            <Expand isOpen={isOpen}>
              <div className="r-phase-body">
                {isDeploy ? (
                  <DeployPhaseBody
                    context={context}
                    failed={failed}
                    failedPart={failedPart}
                    live={live}
                    model={model}
                    now={now}
                    phase={phase}
                  />
                ) : (
                  <PhaseBody context={context} live={live} model={model} now={now} phase={phase} />
                )}
              </div>
            </Expand>
          </li>
        );
      })}
    </ol>
  );
}

function PhaseHeadContent({
  phase,
  cloudformation,
  live,
  now
}: {
  phase: DeployPhase;
  cloudformation: DeployModel['cloudformation'];
  live: boolean;
  now: number;
}) {
  return (
    <>
      <StatusMark status={phase.status} />
      <span className="r-phase-label">{phase.label}</span>
      <span className="r-phase-meta">
        {cloudformation !== undefined &&
        cloudformation.total > 0 &&
        phase.status !== 'pending' &&
        (cloudformation.action === 'create' || cloudformation.action === 'update')
          ? `${cloudformation.completed} of ${cloudformation.total}`
          : ''}
      </span>
      <span className="r-time">
        {timeText(phase.startedAt, phase.endedAt, live && phase.status === 'running', now)}
      </span>
    </>
  );
}

/** What a phase does: the parts of the app it works on, as one list that never changes shape, and its other steps. */
function PhaseBody({
  phase,
  model,
  context,
  live,
  now
}: {
  phase: DeployPhase;
  model: DeployModel;
  context: RunContext;
  live: boolean;
  now: number;
}) {
  const { before, parts, after } = phaseWork(phase, model, context.resources);
  if (before.length + parts.length + after.length === 0) return <p className="r-empty">No steps recorded.</p>;
  return (
    <>
      <StepList live={live} now={now} steps={before} />
      {parts.length > 0 && (
        <ul className="r-groups">
          {parts.map((part) => (
            <PartRow
              context={context}
              isUpload={phase.id === 'UPLOAD'}
              key={part.name}
              live={live}
              now={now}
              part={part}
            />
          ))}
        </ul>
      )}
      <StepList live={live} now={now} steps={after} />
    </>
  );
}

/** What is said of a part while it is built or uploaded, under its name: one line at any time, so no row moves. */
const partText = (part: PartWork, isUpload: boolean): string => {
  if (part.status === 'pending') return 'Waiting';
  if (part.status === 'failed') return isUpload ? "Couldn't upload" : "Couldn't build";
  if (part.status === 'running') return part.output ?? (isUpload ? 'Uploading' : 'Building');
  if (isUpload) return 'Uploaded';
  if (part.made !== undefined) return part.made;
  const count = part.functions?.total ?? 0;
  return count === 0 ? 'Built' : `Built · ${count} ${count === 1 ? 'function' : 'functions'}`;
};

/** One part of the app being built or uploaded, as the same card it is while AWS creates it. */
function PartRow({
  part,
  context,
  isUpload,
  live,
  now
}: {
  part: PartWork;
  context: RunContext;
  isUpload: boolean;
  live: boolean;
  now: number;
}) {
  const { title, icon } = partTitle(part.name, context);
  const isOutput = part.status === 'running' && part.output !== undefined;
  const text = partText(part, isUpload);
  return (
    <li className={`r-group is-${part.status}`}>
      <div className="r-group-head is-static">
        <span aria-hidden className="r-group-icon">
          {icon}
        </span>
        <span className="r-group-title">
          <span className="r-group-part">{title}</span>
          <span className="r-group-name">{part.name}</span>
        </span>
        <span className="r-time">{timeText(part.startedAt, part.endedAt, live && part.status === 'running', now)}</span>
        <span className="r-group-now">
          <StatusMark size="small" status={part.status} />
          <span className={`r-group-for${isOutput ? ' is-output' : ''}`} title={text}>
            {text}
          </span>
        </span>
      </div>
    </li>
  );
}

function StepList({ steps, live, now }: { steps: readonly DeployStep[]; live: boolean; now: number }) {
  if (steps.length === 0) return null;
  return (
    <ul className="r-steps">
      {steps.map((step) => (
        <li className={`r-step is-${step.status}`} key={step.key}>
          <div className="r-step-line">
            <StatusMark size="small" status={step.status} />
            <span className={`r-step-label${step.instance === undefined || JOB_NAMES[step.label] ? '' : ' is-code'}`}>
              {JOB_NAMES[step.label] ?? step.label}
            </span>
            <span className="r-step-detail" title={step.detail}>
              {step.detail ?? ''}
            </span>
            <span className="r-time">
              {timeText(step.startedAt, step.endedAt, live && step.status === 'running', now)}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function DeployPhaseBody({
  model,
  phase,
  context,
  live,
  failed,
  failedPart,
  now
}: {
  model: DeployModel;
  phase: DeployPhase;
  context: RunContext;
  live: boolean;
  failed: boolean;
  failedPart: string | undefined;
  now: number;
}) {
  // In the order every screen lists them. A new app's parts are all there from the start, each waiting in its place;
  // an update lists only what it changes, which nobody knows before AWS says it.
  const names = resourceOrder(context.resources).map(([name]) => name);
  const isUpdate = context.isUpdate ?? model.cloudformation?.action === 'update';
  const reported = groupResources(model.resources, names);
  const isCreating = model.cloudformation === undefined || model.cloudformation.action === 'create';
  const groups =
    isUpdate || !isCreating
      ? reported
      : [...names, SHARED_GROUP].map(
          (name): ResourceGroup =>
            reported.find((group) => group.name === name) ?? {
              name,
              resources: [],
              status: 'done',
              done: 0,
              running: 0
            }
        );
  const statuses = partStatuses(model, context.resources, live || failed ? 'running' : 'succeeded', isUpdate);
  const isOver = names.every((name) => statuses[name] !== 'creating' && statuses[name] !== 'waiting');
  // CloudFormation's own operation is the groups below; anything else the phase ran (a release command) is a step.
  const otherSteps = phase.steps.filter((step) => !step.key.startsWith('UPDATE_STACK::'));
  return (
    <>
      {groups.length === 0 && phase.status === 'running' && (
        <p className="r-empty">
          <StatusMark size="small" status="running" />
          Waiting for AWS to start
        </p>
      )}
      {groups.length > 0 && (
        <div className="r-groups">
          {groups.map((group) => (
            <GroupBlock
              context={context}
              group={group}
              isFailed={failed && group.running > 0 && (failedPart === undefined || failedPart === group.name)}
              key={group.name || 'shared'}
              live={live}
              now={now}
              onlyPart={groups.length === 1}
              // What the parts share is there once they all are: until then more of it may start.
              status={group.name === SHARED_GROUP ? (isOver ? 'ready' : 'creating') : statuses[group.name]!}
            />
          ))}
        </div>
      )}
      {otherSteps.length > 0 && <StepList live={live} now={now} steps={otherSteps} />}
    </>
  );
}

const partTitle = (name: string, context: RunContext): { title: string; icon: ReactNode } => {
  const resource = context.resources[name];
  if (name === SHARED_GROUP || resource === undefined) {
    return { title: 'Shared resources', icon: <BiNetworkChart size={16} /> };
  }
  return {
    title: capitalized(partName(name, resource, context.services)),
    icon: <ResourceShape resourceType={resource.type} size={20} />
  };
};

const statusOf = (resource: DeployResource, live: boolean, isFailed: boolean): StepStatus | 'removed' =>
  resource.status === 'in-progress'
    ? isFailed
      ? 'failed'
      : live
        ? 'running'
        : 'pending'
    : resource.action === 'DELETE'
      ? 'removed'
      : 'done';

const epoch = (iso: string | undefined) => (iso === undefined ? undefined : Date.parse(iso));

/** The resource a part waits for: of those in progress, the one that started first. */
const slowestOf = (resources: readonly DeployResource[]): DeployResource | undefined =>
  resources
    .filter((resource) => resource.status === 'in-progress')
    .toSorted((left, right) => (left.startedAt ?? '').localeCompare(right.startedAt ?? ''))[0];

/** The line under a part's name while AWS creates it, its mark first. Always there, so no card changes its height. */
const groupLine = ({
  group,
  status,
  live,
  isFailed
}: {
  group: ResourceGroup;
  status: PartStatus;
  live: boolean;
  isFailed: boolean;
}): { mark: StepStatus | 'removed'; text: string; waitsFor?: DeployResource } => {
  const waitsFor = group.running > 0 && (live || isFailed) ? slowestOf(group.resources) : undefined;
  if (waitsFor !== undefined) {
    return { mark: isFailed ? 'failed' : 'running', text: awsTypeName(waitsFor.type), waitsFor };
  }
  if (status === 'removed') return { mark: 'removed', text: PART_WORDS.removed! };
  if (status === 'ready' || status === 'updated' || status === 'untouched') {
    return { mark: 'done', text: PART_WORDS[status] ?? PART_WORDS.ready! };
  }
  if (group.resources.length === 0) return { mark: 'pending', text: live ? 'Waiting' : 'Not started' };
  // Its next resources need ones of other parts: a service waits for the network.
  return live ? { mark: 'pending', text: 'Waiting for other parts' } : { mark: 'pending', text: 'Stopped' };
};

/**
 * One part of the app and the AWS resources it is made of: its name, and under it what it waits for and how far it is.
 * Both lines are always there, so a part that has nothing running for a moment does not move the ones below it. Opened,
 * every resource in the order AWS started them.
 */
function GroupBlock({
  group,
  status: partStatus,
  context,
  live,
  isFailed,
  onlyPart,
  now
}: {
  group: ResourceGroup;
  /** How far the part is as a whole, as the picture shows it. */
  status: PartStatus;
  context: RunContext;
  live: boolean;
  /** This part is the one that failed. */
  isFailed: boolean;
  /** The only part of the deploy: opened from the start. */
  onlyPart: boolean;
  now: number;
}) {
  const [userOpen, setUserOpen] = useState<boolean | undefined>(undefined);
  const isOpen = userOpen ?? (onlyPart && !live);
  const { title, icon } = partTitle(group.name, context);
  const deleted = group.resources.filter(({ action }) => action === 'DELETE');
  const removed = deleted.filter((resource) => resource.status === 'complete').length;
  const status = isFailed ? 'failed' : group.running === 0 ? 'done' : live ? 'running' : 'stopped';
  const count =
    deleted.length > 0
      ? live || group.running > 0
        ? `${removed} of ${group.resources.length} deleted`
        : `${removed} deleted`
      : group.resources.length === 0
        ? ''
        : group.running === 0
          ? `${group.done} done`
          : `${group.done} of ${group.resources.length} done`;
  const { mark, text, waitsFor } = groupLine({ group, status: partStatus, live, isFailed });

  return (
    <section
      aria-label={title}
      className={`r-group is-${status}${isOpen ? ' is-open' : ''}`}
      // How much of the part exists: a line along its foot while it is being made.
      style={{ ['--r-made' as string]: group.resources.length === 0 ? 0 : group.done / group.resources.length }}
    >
      <button
        aria-expanded={group.resources.length === 0 ? undefined : isOpen}
        className="r-group-head"
        disabled={group.resources.length === 0}
        onClick={() => setUserOpen(!isOpen)}
        type="button"
      >
        <span aria-hidden className="r-group-icon">
          {icon}
        </span>
        <span className="r-group-title">
          <span className="r-group-part">{title}</span>
          {group.name !== SHARED_GROUP && <span className="r-group-name">{group.name}</span>}
        </span>
        <span className="r-group-count">{count}</span>
        <span className="r-time">{timeText(group.startedAt, group.endedAt, live && group.running > 0, now)}</span>
        {group.resources.length > 0 && <BiChevronRight aria-hidden className="r-chevron" size={18} />}
        <span className="r-group-now">
          <StatusMark size="small" status={mark} />
          <span className="r-group-for" title={waitsFor?.id}>
            {text}
          </span>
          {waitsFor !== undefined && (
            <span className="r-group-since">{timeText(epoch(waitsFor.startedAt), undefined, live, now)}</span>
          )}
        </span>
      </button>
      <Expand isOpen={isOpen}>
        <ul aria-label={`AWS resources for ${title}`} className="r-resources">
          {group.resources.map((resource) => {
            const resourceStatus = statusOf(resource, live, isFailed);
            return (
              <li className={`r-res is-${resourceStatus}`} key={resource.id} title={awsTypeDescription(resource.type)}>
                <StatusMark size="small" status={resourceStatus} />
                <span className="r-res-type">{awsTypeName(resource.type)}</span>
                <span className="r-res-id" title={resource.id}>
                  {resource.id}
                </span>
                <span className="r-time">
                  {resourceStatus === 'removed'
                    ? 'deleted'
                    : timeText(
                        epoch(resource.startedAt),
                        epoch(resource.endedAt),
                        live && resource.status === 'in-progress',
                        now
                      )}
                </span>
              </li>
            );
          })}
        </ul>
      </Expand>
    </section>
  );
}
