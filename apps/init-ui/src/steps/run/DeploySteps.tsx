import { ResourceShape } from '@stacktape/ui-react/resource-shape';
import { useMemo, useState, type ReactNode } from 'react';
import { BiChevronRight } from 'react-icons/bi';
import type { ConfigResources } from '../../config-resources';
import {
  clock,
  CONNECT_PHASE,
  epoch,
  type DeployModel,
  type DeployOutcome,
  type DeployPhase,
  type DeployResource,
  type StepStatus
} from '../../deploy-model';
import { Expand } from '../../components/Expand';
import { partName } from '../../part-names';
import { awsTypeDescription, awsTypeName, waitNoun } from './aws-types';
import {
  aboutMinutes,
  awsReason,
  deploySteps,
  isResourceCancelled,
  type PartRow,
  type RowStatus,
  type StepView,
  type WorkRow
} from './deploy-view';
import { useNow } from './use-now';

export type RunContext = {
  resources: ConfigResources;
  services: ReadonlyArray<{ name: string; framework?: string; language?: string }>;
  /** The deploy changes an app that already runs. Without it, what AWS reports says so. */
  isUpdate?: boolean;
};

const NONE: readonly string[] = [];

type Mark = StepStatus | 'removed';

/**
 * Where a step is, in the marks of the wizard's own progress path (`StepPath`): done is filled with a check, the one
 * running is a ring with a dot and a soft halo, what waits is an empty ring, a warning is filled amber with a bar, and a
 * failure is filled red with a cross. Something the deploy had nothing to do for is a dash. Small, inside a step, the
 * same without the circle.
 */
export function StatusMark({ status, size = 'normal' }: { status: Mark; size?: 'normal' | 'small' }) {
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
      ) : status === 'warning' ? (
        <svg viewBox="0 0 12 12">
          <path d="M6 3v3.6M6 8.8v.1" />
        </svg>
      ) : status === 'skipped' ? (
        <svg viewBox="0 0 12 12">
          <path d="M3.5 6h5" />
        </svg>
      ) : null}
    </span>
  );
}

/** A row's state as a mark. */
const markOf = (status: RowStatus): Mark =>
  status === 'waiting' || status === 'stopped' ? 'pending' : status === 'unchanged' ? 'skipped' : status;

/** How long something took, or how long it has run: always a clock, in the one column every row shares. */
const timeText = (startedAt: number | undefined, endedAt: number | undefined, running: boolean, now: number) => {
  if (startedAt === undefined) return '';
  if (running) return clock(now - startedAt);
  return endedAt === undefined ? '' : clock(endedAt - startedAt);
};

const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** "233 MB", "8.6 kB": a size as people read it. */
const size = (bytes: number) =>
  bytes >= 1_000_000_000
    ? `${(bytes / 1_000_000_000).toFixed(1)} GB`
    : bytes >= 1_000_000
      ? `${Math.round(bytes / 1_000_000)} MB`
      : bytes >= 1000
        ? `${(bytes / 1000).toFixed(1)} kB`
        : `${bytes} B`;

const ARTIFACTS: Readonly<Record<string, string>> = {
  'container-image': 'Container image',
  'lambda-zip': 'Function code',
  'static-files': 'Site files',
  layer: 'Shared code'
};

/** What a build made, from its outcome: "Container image · 233 MB". */
export const madeText = (made: DeployOutcome | undefined): string | undefined => {
  if (made === undefined || made.kind === 'unchanged') return undefined;
  if (made.kind === 'count') return `${made.value} ${made.unit}`;
  const bytes = made.zippedBytes ?? made.bytes;
  return `${ARTIFACTS[made.artifact] ?? 'Build'}${bytes === undefined ? '' : ` · ${size(bytes)}`}`;
};

/** What the work of the steps for no one resource is called; the CLI's own title for anything else. */
const WORK_LABELS: Readonly<Record<string, string>> = {
  LOAD_AWS_CREDENTIALS: 'AWS credentials',
  LOAD_USER_DATA: 'Stacktape account',
  LOAD_CONFIG_FILE: 'Configuration',
  LOAD_METADATA_FROM_AWS: 'Current state on AWS',
  FETCH_STACK_DATA: 'Current state on AWS',
  FETCH_PREVIOUS_ARTIFACTS: 'Previous builds',
  INSTALL_DEPENDENCIES: 'Dependencies',
  RESOLVE_CONFIG: 'CloudFormation template',
  CREATE_RESOURCES_FOR_ARTIFACTS: 'Storage for the build',
  BUILD_CODE: 'Code your functions share',
  UPLOAD_SHARED_LAYER: 'Code your functions share',
  REFETCH_STACK_DATA: 'App addresses',
  INVALIDATE_CACHE: 'CDN cache',
  RUN_RELEASE_COMMAND: 'Release command',
  DELETE_OBSOLETE_ARTIFACTS: 'Old builds',
  RUN_SCRIPT: 'Script'
};

const workLabel = (row: WorkRow) => WORK_LABELS[row.eventType] ?? row.title;

/** What one resource of the app looks like in a row: the same name and shape as on Review and in the picture. */
const partTitle = (name: string, context: RunContext): { title: string; icon?: string } => {
  const resource = context.resources[name];
  if (resource === undefined) return { title: name };
  return { title: capitalized(partName(name, resource, context.services)), icon: resource.type };
};

/** "3 of 8". */
const countText = (count: { done: number; total: number }) => `${count.done} of ${count.total}`;

/** The second line of a resource's row while it runs. */
const runningLine = (row: PartRow, phase: string, update: boolean): { text: string; isOutput?: boolean } => {
  if (phase === 'DEPLOY') {
    const expected = row.waitsFor?.expectedSeconds;
    if (row.waitsFor !== undefined && expected !== undefined && expected >= 60) {
      return { text: `${waitNoun(row.waitsFor.type)} · usually ${aboutMinutes(expected)}` };
    }
    if (row.count !== undefined) return { text: `${countText(row.count)} AWS resources` };
    return { text: row.doing ?? (update ? 'Updating' : 'Creating') };
  }
  if (row.output !== undefined) return { text: row.output, isOutput: true };
  if (row.progress !== undefined && row.progress.unit === 'percent') {
    return { text: `${phase === 'UPLOAD' ? 'Uploading' : 'Working'} · ${row.progress.done}%` };
  }
  if (phase === 'UPLOAD')
    return { text: row.count === undefined ? 'Uploading' : `Uploading · ${countText(row.count)}` };
  return { text: row.doing ?? 'Building' };
};

/** The second line of a resource's row, under its name: one line at any time, so no row moves. */
const partLine = (row: PartRow, phase: string, update: boolean): { text: string; isOutput?: boolean } => {
  switch (row.status) {
    case 'waiting':
      return { text: 'Waiting' };
    case 'stopped':
      return { text: 'Stopped' };
    case 'failed':
      return { text: row.failure ?? (phase === 'UPLOAD' ? "Couldn't upload" : 'Failed') };
    case 'unchanged':
      return {
        text: phase === 'BUILD_AND_PACKAGE' ? 'Unchanged' : phase === 'UPLOAD' ? 'Already on AWS' : 'No changes'
      };
    case 'running':
      return runningLine(row, phase, update);
    default: {
      const made = madeText(row.made);
      if (phase === 'BUILD_AND_PACKAGE') {
        return { text: made ?? (row.parts.length > 0 ? `Built · ${row.parts.length} functions` : 'Built') };
      }
      if (phase === 'UPLOAD')
        return { text: row.count === undefined ? 'Uploaded' : `Uploaded · ${row.count.total} files` };
      if (phase === 'DEPLOY') {
        const isNew = !update || row.aws.some((resource) => resource.action === 'CREATE');
        return { text: isNew ? 'Ready' : 'Updated' };
      }
      return { text: made ?? 'Done' };
    }
  }
};

const stopState = (live: boolean, failed: boolean, model: DeployModel): 'succeeded' | 'failed' | undefined =>
  live ? undefined : failed || model.phases.some((phase) => phase.status === 'failed') ? 'failed' : 'succeeded';

/**
 * Every step of the deploy, and in the one running the resources of the app it works on, each in its own place from the
 * step's start. Every row has its time in one column at the right edge; the finished steps fold to one line, and each
 * can be opened to see what it did. Opened, a resource shows its AWS resources.
 */
export function DeploySteps({
  model,
  context,
  live,
  failed = false,
  initiallyOpen = NONE
}: {
  model: DeployModel;
  context: RunContext;
  /** The deploy is running: the open step follows it and the times tick. */
  live: boolean;
  failed?: boolean;
  /** Steps open from the start on a finished deploy. */
  initiallyOpen?: readonly string[];
}) {
  const now = useNow(live);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const update = context.isUpdate ?? model.stack?.action === 'update';
  const stopped = stopState(live, failed, model);
  const steps = useMemo(
    () => deploySteps(model, { resources: context.resources, update, ...(stopped === undefined ? {} : { stopped }) }),
    [model, context.resources, update, stopped]
  );
  // Connecting the AWS account comes before the CLI's own phases, and is not one of them.
  const hasStarted = steps.some((step) => step.phase.id !== CONNECT_PHASE && step.phase.status !== 'pending');
  const isConnecting = model.phases.some((phase) => phase.id === CONNECT_PHASE && phase.status === 'running');
  const first = steps.find((step) => step.phase.id !== CONNECT_PHASE);

  return (
    <ol aria-label="Deploy steps" className="r-phases">
      {steps.map((listed) => {
        // Before the CLI reports its first phase it is on the first one.
        const step =
          live && !hasStarted && !isConnecting && listed === first
            ? { ...listed, phase: { ...listed.phase, status: 'running' as const } }
            : listed;
        const { phase } = step;
        const canOpen =
          phase.id !== CONNECT_PHASE && phase.status !== 'pending' && phase.status !== 'skipped' && hasRows(step);
        const isOpen =
          canOpen &&
          (opened[phase.id] ??
            (live
              ? phase.status === 'running' || phase.status === 'failed'
              : initiallyOpen.includes(phase.id) || phase.status === 'failed'));
        const head = <StepHead live={live} now={now} phase={phase} />;
        return (
          <li className={`r-phase is-${phase.status}${isOpen ? ' is-open' : ''}`} data-phase={phase.id} key={phase.id}>
            {canOpen ? (
              <button
                aria-expanded={isOpen}
                className="r-phase-head"
                onClick={() => setOpened({ ...opened, [phase.id]: !isOpen })}
                type="button"
              >
                {head}
              </button>
            ) : (
              <div className="r-phase-head is-static">{head}</div>
            )}
            {canOpen && (
              <Expand isOpen={isOpen}>
                <div className="r-phase-body">
                  <StepBody context={context} live={live} now={now} step={step} update={update} />
                </div>
              </Expand>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const hasRows = (step: StepView) => step.parts.length + step.work.length + step.stackOwn.length > 0;

function StepHead({ phase, live, now }: { phase: DeployPhase; live: boolean; now: number }) {
  return (
    <>
      <StatusMark status={phase.status} />
      <span className="r-phase-label">
        {phase.label}
        <BiChevronRight aria-hidden className="r-chevron" size={16} />
      </span>
      <span className="r-time">
        {timeText(phase.startedAt, phase.endedAt, live && phase.status === 'running', now)}
      </span>
    </>
  );
}

/** What a step does: the resources of the app it works on, in the app's order, then the rest of its work. */
function StepBody({
  step,
  context,
  live,
  now,
  update
}: {
  step: StepView;
  context: RunContext;
  live: boolean;
  now: number;
  update: boolean;
}) {
  return (
    <>
      {step.parts.length > 0 && (
        <ul aria-label={`Resources in ${step.phase.label}`} className="r-rows">
          {step.parts.map((row) => (
            <PartItem
              context={context}
              key={row.name}
              live={live}
              now={now}
              phase={step.phase.id}
              row={row}
              update={update}
            />
          ))}
        </ul>
      )}
      {step.stackOwn.length > 0 && <StackOwnItem live={live} now={now} resources={step.stackOwn} />}
      {step.work.length > 0 && (
        <ul aria-label={`Other work in ${step.phase.label}`} className="r-rows is-work">
          {step.work.map((row) => (
            <li className={`r-work is-${row.status}`} key={row.id}>
              <StatusMark size="small" status={markOf(row.status)} />
              <span className="r-work-label">{workLabel(row)}</span>
              <span className="r-time">
                {timeText(row.startedAt, row.endedAt, live && row.status === 'running', now)}
              </span>
              {row.failure !== undefined && <span className="r-work-failure">{row.failure}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** One resource of the app in a step: its name, what is happening to it, its time; opened, its AWS resources. */
function PartItem({
  row,
  phase,
  context,
  live,
  now,
  update
}: {
  row: PartRow;
  phase: string;
  context: RunContext;
  live: boolean;
  now: number;
  update: boolean;
}) {
  const [isOpen, setOpen] = useState(false);
  const { title, icon } = partTitle(row.name, context);
  const line = partLine(row, phase, update);
  const detail = row.aws.length > 0 || row.parts.length > 0;
  const content = (
    <>
      <span aria-hidden className="r-row-icon">
        {icon === undefined ? null : <ResourceShape resourceType={icon} size={20} />}
      </span>
      <span className="r-row-title">
        <span className="r-row-name">{title}</span>
        <span className="r-row-id">{row.name}</span>
        {detail && <BiChevronRight aria-hidden className="r-chevron" size={16} />}
      </span>
      <span className="r-time">{timeText(row.startedAt, row.endedAt, live && row.status === 'running', now)}</span>
      <span className="r-row-now">
        <StatusMark size="small" status={markOf(row.status)} />
        <span className={`r-row-text${line.isOutput === true ? ' is-output' : ''}`} title={line.text}>
          {line.text}
        </span>
      </span>
    </>
  );
  return (
    <li className={`r-row is-${row.status}${isOpen ? ' is-open' : ''}`}>
      {detail ? (
        <RowHead
          className="r-row-head"
          isOpen={isOpen}
          label={`${title} ${row.name}`}
          onToggle={() => setOpen(!isOpen)}
        >
          {content}
        </RowHead>
      ) : (
        <div className="r-row-head">{content}</div>
      )}
      {detail && (
        <Expand isOpen={isOpen}>
          {row.parts.length > 0 && (
            <ul aria-label={`Parts of ${title}`} className="r-aws">
              {row.parts.map((part) => (
                <li className={`r-aws-row is-${part.status}`} key={part.name}>
                  <StatusMark size="small" status={markOf(part.status)} />
                  <span className="r-aws-type is-code">{part.name}</span>
                  <span className="r-aws-id">{madeText(part.made) ?? ''}</span>
                  <span className="r-time">
                    {timeText(part.startedAt, part.endedAt, live && part.status === 'running', now)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {row.aws.length > 0 && <AwsList live={live} now={now} resources={row.aws} title={title} />}
        </Expand>
      )}
    </li>
  );
}

/** The line of a row that opens it in place: a resource's row and the stack's own line. */
function RowHead({
  className,
  isOpen,
  label,
  onToggle,
  children
}: {
  className: string;
  isOpen: boolean;
  /** What a screen reader says for it, when its words do not say it whole. */
  label?: string;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      aria-expanded={isOpen}
      {...(label === undefined ? {} : { 'aria-label': label })}
      className={className}
      onClick={onToggle}
      type="button"
    >
      {children}
    </button>
  );
}

/** The AWS resources the stack makes for itself: one quiet line, opened like a resource. */
function StackOwnItem({ resources, live, now }: { resources: readonly DeployResource[]; live: boolean; now: number }) {
  const [isOpen, setOpen] = useState(false);
  const done = resources.filter((resource) => resource.status === 'complete' || resource.status === 'skipped').length;
  const failedOne = resources.find((resource) => resource.status === 'failed');
  const running = resources.some((resource) => resource.status === 'in-progress');
  const status: RowStatus =
    failedOne !== undefined
      ? 'failed'
      : done === resources.length
        ? 'done'
        : running && live
          ? 'running'
          : resources.some(isResourceCancelled)
            ? 'stopped'
            : 'waiting';
  const starts = resources.flatMap((resource) => epoch(resource.startedAt) ?? []);
  const ends = resources.flatMap((resource) => epoch(resource.endedAt) ?? []);
  const startedAt = starts.length === 0 ? undefined : Math.min(...starts);
  const endedAt = status === 'running' || ends.length === 0 ? undefined : Math.max(...ends);
  return (
    <div className={`r-own is-${status}${isOpen ? ' is-open' : ''}`}>
      <RowHead className="r-own-head" isOpen={isOpen} onToggle={() => setOpen(!isOpen)}>
        <StatusMark size="small" status={markOf(status)} />
        <span className="r-own-label">
          Supporting AWS resources
          <span className="r-own-count">{countText({ done, total: resources.length })}</span>
          <BiChevronRight aria-hidden className="r-chevron" size={16} />
        </span>
        <span className="r-time">{timeText(startedAt, endedAt, live && status === 'running', now)}</span>
        {failedOne?.reason !== undefined && <span className="r-work-failure">{awsReason(failedOne.reason)}</span>}
      </RowHead>
      <Expand isOpen={isOpen}>
        <AwsList live={live} now={now} resources={resources} title="the stack" />
      </Expand>
    </div>
  );
}

const resourceMark = (resource: DeployResource, live: boolean): Mark =>
  resource.status === 'in-progress'
    ? live
      ? 'running'
      : 'pending'
    : resource.status === 'complete'
      ? resource.action === 'DELETE'
        ? 'removed'
        : 'done'
      : resource.status === 'failed'
        ? 'failed'
        : resource.status === 'skipped'
          ? 'skipped'
          : 'pending';

/** AWS resources as CloudFormation names them: what it is, its logical ID, and how long AWS took. */
function AwsList({
  resources,
  title,
  live,
  now
}: {
  resources: readonly DeployResource[];
  title: string;
  live: boolean;
  now: number;
}) {
  return (
    <ul aria-label={`AWS resources for ${title}`} className="r-aws">
      {resources.map((resource) => (
        <li
          className={`r-aws-row is-${resourceMark(resource, live)}`}
          key={resource.id}
          title={awsTypeDescription(resource.type)}
        >
          <StatusMark size="small" status={resourceMark(resource, live)} />
          <span className="r-aws-type">{awsTypeName(resource.type)}</span>
          <span className="r-aws-id" title={resource.id}>
            {resource.id}
          </span>
          <span className="r-time">
            {timeText(
              epoch(resource.startedAt),
              epoch(resource.endedAt),
              live && resource.status === 'in-progress',
              now
            )}
          </span>
          {resource.status === 'failed' && resource.reason !== undefined && (
            <span className="r-work-failure">{awsReason(resource.reason)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
