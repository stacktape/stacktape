import type { ConfigResources } from '../../config-resources';
import type { DeployModel } from '../../deploy-model';
import type { WizardState } from '../../session';
import type { StepView } from './deploy-view';

/** How far each part of the app is, as the picture of the app and its list on a phone say it. */

type Deployment = NonNullable<WizardState['deployment']>;

/** `untouched`: an update has not changed this part, so it keeps running as it was. */
export type PartStatus =
  | 'waiting'
  | 'creating'
  | 'updating'
  | 'ready'
  | 'updated'
  | 'untouched'
  | 'removing'
  | 'removed'
  | 'restoring';

/** Whether this deploy changes a stack that already runs, rather than creating it. */
export const isUpdate = (state: Pick<WizardState, 'deployTarget'>, model: DeployModel): boolean =>
  state.deployTarget === undefined ||
  state.deployTarget.status === 'blocked' ||
  state.deployTarget.status === 'unverified'
    ? model.stack?.action === 'update'
    : state.deployTarget.status === 'updateable';

/** CloudFormation undoes the deploy. The CLI stops watching a failed deploy as that starts, so this is rare. */
export const isRollingBack = (model: DeployModel): boolean =>
  model.stack?.action === 'rollback' || model.stack?.action === 'delete';

type DeployRow = StepView['parts'][number];

/** A part while CloudFormation undoes the deploy. */
const rolledBackStatus = (row: DeployRow | undefined, update: boolean): PartStatus => {
  if (update) return row?.status === 'running' ? 'restoring' : 'untouched';
  const isGone =
    row !== undefined &&
    row.aws.length > 0 &&
    row.aws.every((resource) => resource.action === 'DELETE' && resource.status === 'complete');
  return isGone ? 'removed' : 'removing';
};

/** A part of a deploy that goes forward. */
const partStatus = (
  row: DeployRow | undefined,
  status: Deployment['status'],
  update: boolean,
  isNew: boolean
): PartStatus => {
  if (status === 'succeeded') return row?.status === 'unchanged' ? 'untouched' : isNew ? 'ready' : 'updated';
  switch (row?.status) {
    case 'running':
      return isNew ? 'creating' : 'updating';
    case 'done':
    case 'warning':
      return isNew ? 'ready' : 'updated';
    case 'unchanged':
      return 'untouched';
    default:
      return update ? 'untouched' : 'waiting';
  }
};

/**
 * How far the deploy has got with each part of the app: its row in the CloudFormation step, which says from the part's
 * own AWS resources whether CloudFormation has started on it and whether all of it exists. In an update a part with
 * nothing planned keeps running as it was.
 */
export const partStatuses = (
  steps: readonly StepView[],
  resources: ConfigResources,
  status: Deployment['status'],
  update: boolean,
  model: DeployModel
): Record<string, PartStatus> => {
  const rows = steps.find((step) => step.phase.id === 'DEPLOY')?.parts ?? [];
  const rollingBack = isRollingBack(model);
  return Object.fromEntries(
    Object.keys(resources).map((name): [string, PartStatus] => {
      const row = rows.find((candidate) => candidate.name === name);
      // A part an update adds is created; one it changes keeps running meanwhile.
      const isNew = !update || (row?.aws.some((resource) => resource.action === 'CREATE') ?? false);
      return [name, rollingBack ? rolledBackStatus(row, update) : partStatus(row, status, update, isNew)];
    })
  );
};

/** What the picture and the list of parts say about a part. Nothing about one an update has not touched. */
export const PART_WORDS: Readonly<Record<PartStatus, string | undefined>> = {
  waiting: 'Waiting',
  creating: 'Creating…',
  updating: 'Updating…',
  ready: 'Ready',
  updated: 'Updated',
  untouched: undefined,
  removing: 'Deleting…',
  removed: 'Deleted',
  restoring: 'Restoring…'
};

export const isDone = (status: PartStatus) => status === 'ready' || status === 'updated';
export const isWorking = (status: PartStatus) =>
  status === 'creating' || status === 'updating' || status === 'removing' || status === 'restoring';
