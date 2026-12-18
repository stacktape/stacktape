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
    .map((line) => JSON.parse(line) as DeployRecord);

type StreamResource = { logicalId: string; resourceType?: string; action: DeployResource['action'] };

/**
 * The AWS resources as the wizard's server folds them (`deploy-resources.ts` in the CLI): planned by the `stack`
 * record, then each at its latest state. Enough of it for the captures.
 */
export const foldedResources = (records: readonly DeployRecord[]): DeployResource[] => {
  const resources = new Map<string, DeployResource>();
  for (const record of records as ReadonlyArray<DeployRecord & Record<string, unknown>>) {
    if (record.type === 'stack') {
      for (const planned of (record.resources ?? []) as ReadonlyArray<StreamResource & Partial<DeployResource>>) {
        resources.set(planned.logicalId, {
          id: planned.logicalId,
          ...(planned.resourceType === undefined ? {} : { type: planned.resourceType }),
          action: planned.action,
          status: 'planned',
          ...(planned.owner === undefined ? {} : { owner: planned.owner }),
          ...(planned.expectedSeconds === undefined ? {} : { expectedSeconds: planned.expectedSeconds })
        });
      }
    }
    if (record.type !== 'resource' || record.cleanup === true) continue;
    const id = record.logicalId as string;
    const known = resources.get(id);
    const status = record.status as DeployResource['status'];
    resources.set(id, {
      ...known,
      id,
      action: record.action as DeployResource['action'],
      ...(typeof record.resourceType === 'string' ? { type: record.resourceType } : {}),
      ...(typeof record.owner === 'string' ? { owner: record.owner } : {}),
      status,
      ...(known?.startedAt === undefined && status !== 'cancelled' ? { startedAt: record.ts! } : {}),
      ...(status === 'in-progress' ? {} : { endedAt: record.ts! }),
      ...(typeof record.reason === 'string' ? { reason: record.reason } : {})
    });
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
