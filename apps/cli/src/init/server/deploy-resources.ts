/**
 * A deploy's `--agent` stream (`tui-manager/output/jsonl-types.ts`), kept at a size the page can be sent many times a
 * second however long the deploy runs.
 *
 * The page draws the deploy from the stream's own records: `plan`, `event`, `phase`, `stack`, `resource`, `output`,
 * `log` and `result`. Two of them grow with the deploy rather than with its work:
 *
 * - `resource`: one record per CloudFormation change of an AWS resource. They are folded here into the latest state
 *   of each resource, keyed by logical ID, together with what the `stack` record planned for it.
 * - `event` with status `running`: progress ticks. Only the newest tick of each activity stays.
 *
 * Everything else is kept in order, in a capped list whose oldest build output leaves first.
 */

export type DeployResource = {
  /** The logical ID in the template, e.g. `MainDatabaseDbInstance`. */
  id: string;
  /** The CloudFormation type, e.g. `AWS::RDS::DBInstance`. */
  type?: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  /**
   * `planned`: the stack operation will touch it and has not started on it yet. `cancelled`: AWS stopped or never
   * started it because another resource failed; it did not fail itself.
   */
  status: 'planned' | 'in-progress' | 'complete' | 'failed' | 'cancelled' | 'skipped';
  /** The configuration resource it belongs to; absent for the stack's own resources. */
  owner?: string;
  /** How long such a resource usually takes, as the CLI estimates it. */
  expectedSeconds?: number;
  /** CloudFormation's reason, when it failed. */
  reason?: string;
  /** When CloudFormation started on it. */
  startedAt?: string;
  endedAt?: string;
};

type ResourceRecord = {
  type?: unknown;
  ts?: unknown;
  logicalId?: unknown;
  resourceType?: unknown;
  action?: unknown;
  status?: unknown;
  owner?: unknown;
  reason?: unknown;
  cleanup?: unknown;
  expectedSeconds?: unknown;
  resources?: unknown;
};

/** Past this, a stack is far beyond anything the page can show row by row; the newest entries win. */
const MAX_RESOURCES = 1500;

const actionOf = (value: unknown): DeployResource['action'] | undefined =>
  value === 'CREATE' || value === 'UPDATE' || value === 'DELETE' ? value : undefined;

const isoTime = (value: unknown): string | undefined =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : undefined;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

const plannedOf = (entry: ResourceRecord): DeployResource | undefined => {
  const id = text(entry.logicalId);
  const action = actionOf(entry.action);
  if (id === undefined || action === undefined) return undefined;
  const type = text(entry.resourceType);
  const owner = text(entry.owner);
  const expected = typeof entry.expectedSeconds === 'number' ? entry.expectedSeconds : undefined;
  return {
    id,
    ...(type === undefined ? {} : { type }),
    action,
    status: 'planned',
    ...(owner === undefined ? {} : { owner }),
    ...(expected === undefined ? {} : { expectedSeconds: expected })
  };
};

/**
 * Applies one record to the resources seen so far, in place: a `stack` record plans its resources, a `resource` record
 * changes one. Returns whether anything changed.
 */
export const foldDeployResource = (resources: Map<string, DeployResource>, record: unknown): boolean => {
  if (typeof record !== 'object' || record === null) return false;
  const entry = record as ResourceRecord;

  if (entry.type === 'stack') {
    if (!Array.isArray(entry.resources)) return false;
    let changed = false;
    for (const planned of (entry.resources as ResourceRecord[]).map(plannedOf)) {
      if (planned === undefined) continue;
      const existing = resources.get(planned.id);
      // A rollback plans the same resources again with another action: they start over.
      if (existing !== undefined && existing.action === planned.action && existing.status !== 'planned') continue;
      resources.set(planned.id, planned);
      changed = true;
    }
    return changed;
  }

  if (entry.type !== 'resource') return false;
  // The removal of a replaced resource's old copy: the resource itself stays the update the plan announced.
  if (entry.cleanup === true) return false;
  const id = text(entry.logicalId);
  const action = actionOf(entry.action);
  const status = entry.status;
  if (
    id === undefined ||
    action === undefined ||
    (status !== 'in-progress' &&
      status !== 'complete' &&
      status !== 'failed' &&
      status !== 'cancelled' &&
      status !== 'skipped')
  ) {
    return false;
  }
  const at = isoTime(entry.ts);
  const existing = resources.get(id);
  const restarts = existing !== undefined && existing.action !== action;
  const base: DeployResource =
    existing === undefined || restarts ? { id, action, status: 'planned' } : { ...existing, action };
  const type = text(entry.resourceType) ?? base.type;
  const owner = text(entry.owner) ?? base.owner;
  const reason = text(entry.reason);
  const next: DeployResource = {
    ...base,
    ...(type === undefined ? {} : { type }),
    ...(owner === undefined ? {} : { owner }),
    status
  };
  // CloudFormation repeats "in progress" for one resource; the first one is its start.
  if (status === 'in-progress') {
    if (base.status !== 'in-progress' && at !== undefined) next.startedAt = at;
    delete next.endedAt;
  } else {
    if (at !== undefined) next.endedAt = at;
    // What AWS skipped or cancelled before starting has no start.
    if (next.startedAt === undefined && at !== undefined && status !== 'skipped' && status !== 'cancelled') {
      next.startedAt = at;
    }
  }
  if (reason !== undefined) next.reason = reason;
  if (
    existing !== undefined &&
    !restarts &&
    existing.status === next.status &&
    existing.reason === next.reason &&
    existing.type === next.type &&
    existing.owner === next.owner
  ) {
    return false;
  }
  resources.set(id, next);
  while (resources.size > MAX_RESOURCES) {
    const oldest = resources.keys().next().value;
    if (oldest === undefined) break;
    resources.delete(oldest);
  }
  return true;
};

/** The resources in the order the stack operation planned them, then the ones it did not announce. */
export const deployResourceList = (resources: Map<string, DeployResource>): DeployResource[] => [...resources.values()];

/** A build's own output is the most plentiful thing a deploy says, so it leaves a full list first. */
const isExpendable = (record: unknown): boolean =>
  typeof record === 'object' && record !== null && (record as { type?: unknown }).type === 'output';

type Running = { type?: unknown; status?: unknown; id?: unknown };

const isRunningTick = (record: unknown): record is Running & { id: string } =>
  typeof record === 'object' &&
  record !== null &&
  (record as Running).type === 'event' &&
  (record as Running).status === 'running' &&
  typeof (record as Running).id === 'string';

/**
 * The record as the page keeps it, or undefined when the resources hold all of it. A `stack` record's planned resources
 * are in the resources, so the list keeps only that the operation started and what it does.
 */
export const pageRecord = (record: unknown): unknown => {
  if (typeof record !== 'object' || record === null) return record;
  const { type } = record as { type?: unknown };
  if (type === 'resource') return undefined;
  if (type === 'stack') {
    const { resources: _resources, ...rest } = record as Record<string, unknown>;
    return rest;
  }
  return record;
};

/**
 * Appends a record to a capped list. A progress tick replaces the previous tick of its activity. When the list is
 * full, the oldest build output leaves first; only a list of nothing else loses its oldest entry.
 */
export const recordDeployEvent = (list: unknown[], record: unknown, cap: number): unknown[] => {
  if (isRunningTick(record)) {
    const previous = list.findLastIndex((entry) => isRunningTick(entry) && entry.id === record.id);
    if (previous >= 0) list.splice(previous, 1);
  }
  list.push(record);
  while (list.length > cap) {
    const index = list.findIndex(isExpendable);
    list.splice(index >= 0 ? index : 0, 1);
  }
  return list;
};
