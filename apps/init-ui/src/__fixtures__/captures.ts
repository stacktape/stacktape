import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConfigResources } from '../config-resources';
import { buildDeployModel, type DeployModel, type DeployRecord, type DeployResource } from '../deploy-model';

/**
 * Three real `stacktape deploy --agent` runs of one small app (a function and a worker service), for tests: its first
 * deploy, a code-only update, and an update that failed in CloudFormation. Account IDs replaced, build data left out.
 */
export type Capture = 'create' | 'update' | 'failure';

export const CAPTURE_RESOURCES: ConfigResources = {
  api: { type: 'function', properties: {} },
  worker: { type: 'worker-service', properties: {} }
};

export const captured = (name: Capture): DeployRecord[] =>
  readFileSync(join(import.meta.dir, `deploy-${name}.jsonl`), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line): DeployRecord => JSON.parse(line));

type StreamResource = { logicalId: string; resourceType?: string; action: DeployResource['action'] } & Partial<
  Pick<DeployResource, 'owner' | 'expectedSeconds'>
>;

const RESOURCE_STATUSES: ReadonlyArray<DeployResource['status']> = [
  'planned',
  'in-progress',
  'complete',
  'failed',
  'cancelled',
  'skipped'
];
const RESOURCE_ACTIONS: ReadonlyArray<DeployResource['action']> = ['CREATE', 'UPDATE', 'DELETE'];

const resourceStatusOf = (value: unknown) => RESOURCE_STATUSES.find((status) => status === value);
const resourceActionOf = (value: unknown) => RESOURCE_ACTIONS.find((action) => action === value);

/** The resources a `stack` record plans. */
const plannedResources = (fields: Record<string, unknown>): DeployResource[] => {
  const planned: readonly StreamResource[] = Array.isArray(fields.resources) ? fields.resources : [];
  return planned.map((resource) => ({
    id: resource.logicalId,
    ...(resource.resourceType === undefined ? {} : { type: resource.resourceType }),
    action: resource.action,
    status: 'planned',
    ...(resource.owner === undefined ? {} : { owner: resource.owner }),
    ...(resource.expectedSeconds === undefined ? {} : { expectedSeconds: resource.expectedSeconds })
  }));
};

/** A `resource` record over what was known of its resource. */
const foldedResource = (record: DeployRecord, known: DeployResource | undefined): DeployResource => {
  const fields: Record<string, unknown> = record;
  const id = String(fields.logicalId);
  const status = resourceStatusOf(record.status);
  const action = resourceActionOf(record.action);
  if (status === undefined || action === undefined) {
    throw new Error(`The capture has a resource record without a known status or action: ${id}.`);
  }
  const { ts } = record;
  return {
    ...known,
    id,
    action,
    ...(typeof fields.resourceType === 'string' ? { type: fields.resourceType } : {}),
    ...(typeof fields.owner === 'string' ? { owner: fields.owner } : {}),
    status,
    ...(known?.startedAt === undefined && status !== 'cancelled' && ts !== undefined ? { startedAt: ts } : {}),
    ...(status === 'in-progress' || ts === undefined ? {} : { endedAt: ts }),
    ...(typeof fields.reason === 'string' ? { reason: fields.reason } : {})
  };
};

/**
 * The AWS resources as the wizard's server folds them (`deploy-resources.ts` in the CLI): planned by the `stack`
 * record, then each at its latest state. Enough of it for the captures.
 */
export const foldedResources = (records: readonly DeployRecord[]): DeployResource[] => {
  const resources = new Map<string, DeployResource>();
  for (const record of records) {
    if (record.type === 'stack') {
      for (const resource of plannedResources(record)) resources.set(resource.id, resource);
    }
    if (record.type !== 'resource' || Reflect.get(record, 'cleanup') === true) continue;
    const resource = foldedResource(record, resources.get(String(Reflect.get(record, 'logicalId'))));
    resources.set(resource.id, resource);
  }
  return [...resources.values()];
};

/** The model the page draws after the first `count` records of a capture; all of them, finished, without a count. */
export const modelOf = (name: Capture, count?: number): DeployModel => {
  const records = captured(name);
  const seen = records.slice(0, count ?? records.length);
  const over = count === undefined || count >= records.length;
  const ok = records.at(-1)?.ok === true;
  return buildDeployModel(seen, {
    resources: foldedResources(seen),
    update: name !== 'create',
    ...(over ? { stopped: ok ? ('succeeded' as const) : ('failed' as const) } : {})
  });
};
