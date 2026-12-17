import type { ConfigResources } from '../../config-resources';
import type { DeployModel, DeployPhase, DeployStep } from '../../deploy-model';
import { resourceOrder } from '../../part-names';

/**
 * The parts of the app a phase works on, as one list that is whole from the start: each part waits, runs and is done in
 * its own place, and the finished list is the same list. The CLI's stream names a part only once its work starts, and
 * by the job it runs (`backend-service-container`), so the list comes from the configuration and the stream fills it.
 */

export type PartWork = {
  /** The resource's name in the configuration. */
  name: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  /** What it made, once done, when the CLI said: "Container image · 228 MB". */
  made?: string;
  /** Its build's latest line of output, while it runs. */
  output?: string;
  /** A framework site's server functions: how many there are and how many are bundled. */
  functions?: { total: number; done: number };
  startedAt?: number;
  endedAt?: number;
};

export type PhaseWork = {
  /** What the phase did before its first part started: installing the dependencies. */
  before: DeployStep[];
  parts: PartWork[];
  /** Everything else, in the order it started. */
  after: DeployStep[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a container or function is made from the project's own code, not from an image that already exists. */
const isPackaged = (packaging: unknown) => isRecord(packaging) && packaging.type !== 'prebuilt-image';

/** Whether a deploy builds something for this resource. */
export const isBuilt = ({ type, properties }: ConfigResources[string]): boolean => {
  if (type.endsWith('-web')) return true;
  if (type === 'hosting-bucket') return properties.build !== undefined;
  const containers = Array.isArray(properties.containers) ? properties.containers : [properties.container];
  return (
    isPackaged(properties.packaging) ||
    containers.some((container) => isRecord(container) && isPackaged(container.packaging))
  );
};

/** The resource a job belongs to: a function's job has its name, a container's starts with it, in lower case. */
export const partOfJob = (job: string, names: readonly string[]): string | undefined => {
  const root = job.split('.')[0]!.toLowerCase();
  return names
    .filter((name) => root === name.toLowerCase() || root.startsWith(`${name.toLowerCase()}-`))
    .toSorted((left, right) => right.length - left.length)[0];
};

/** What the CLI says about a part whose code is the same as the last deploy's: there is nothing of it to upload. */
const isUnchanged = (part: PartWork) => part.made?.startsWith('Unchanged') === true;

const workOf = (name: string, steps: readonly DeployStep[], output: string | undefined): PartWork => {
  if (steps.length === 0) return { name, status: 'pending' };
  const status = steps.some((step) => step.status === 'failed')
    ? 'failed'
    : steps.some((step) => step.status === 'running')
      ? 'running'
      : 'done';
  const functions = steps.flatMap((step) => step.children);
  const starts = steps.flatMap((step) => step.startedAt ?? []);
  const ends = steps.flatMap((step) => step.endedAt ?? []);
  const made = steps.findLast((step) => step.detail !== undefined)?.detail;
  return {
    name,
    status,
    ...(made === undefined || status !== 'done' ? {} : { made }),
    ...(output === undefined || status !== 'running' ? {} : { output }),
    ...(functions.length === 0
      ? {}
      : { functions: { total: functions.length, done: functions.filter((step) => step.status === 'done').length } }),
    ...(starts.length === 0 ? {} : { startedAt: Math.min(...starts) }),
    ...(status === 'running' || ends.length === 0 ? {} : { endedAt: Math.max(...ends) })
  };
};

/** The work of the building or the uploading phase, by part of the app. Any other phase has only steps. */
export const phaseWork = (phase: DeployPhase, model: DeployModel, resources: ConfigResources): PhaseWork => {
  const isUpload = phase.id === 'UPLOAD';
  if (phase.id !== 'BUILD_AND_PACKAGE' && !isUpload) return { before: [], parts: [], after: phase.steps };
  const built = resourceOrder(resources).filter(([, resource]) => isBuilt(resource));
  const names = built.map(([name]) => name);
  const jobs = new Map(
    phase.steps.map((step) => [step, step.instance === undefined ? undefined : partOfJob(step.instance, names)])
  );

  const latestOutput = new Map<string, string>();
  if (!isUpload && phase.status === 'running') {
    for (const entry of model.log) {
      if (entry.level !== 'output' || entry.source === undefined) continue;
      const name = partOfJob(entry.source, names);
      if (name !== undefined) latestOutput.set(name, entry.text.trim());
    }
  }

  const buildPhase = isUpload ? model.phases.find((one) => one.id === 'BUILD_AND_PACKAGE') : undefined;
  const unchanged = new Set(
    buildPhase === undefined
      ? []
      : phaseWork(buildPhase, model, resources)
          .parts.filter(isUnchanged)
          .map(({ name }) => name)
  );
  const parts = built
    // A static site's files go to its bucket once the bucket is there, after AWS made it.
    .filter(([name, resource]) => !isUpload || (resource.type !== 'hosting-bucket' && !unchanged.has(name)))
    .map(([name]) =>
      workOf(
        name,
        phase.steps.filter((step) => jobs.get(step) === name),
        latestOutput.get(name)
      )
    )
    // Over, a phase says what it did: a part it never reported is not one of those.
    .filter((part) => part.status !== 'pending' || phase.status === 'running');

  const firstPart = phase.steps.findIndex((step) => jobs.get(step) !== undefined);
  // Before any part started, everything so far came before them.
  const partsStart = firstPart === -1 && parts.length > 0 ? phase.steps.length : firstPart;
  const isOther = (step: DeployStep) => jobs.get(step) === undefined;
  return {
    before: phase.steps.filter((step, index) => isOther(step) && index < partsStart),
    parts,
    after: phase.steps.filter((step, index) => isOther(step) && index > partsStart)
  };
};
