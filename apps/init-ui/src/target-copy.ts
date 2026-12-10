import type { WizardState } from './session';

type ObservedTarget = NonNullable<WizardState['deployTarget']>;
type BlockedTarget = Extract<ObservedTarget, { status: 'blocked' }>;

/**
 * Why Stacktape will not touch a stack, and the way out.
 *
 * `fix` names the command that is the way out: `delete` only where AWS allows nothing else and the
 * stack holds nothing that worked, `rollback` where CloudFormation's own rollback recovers it.
 */
export const blockedTargetCopy = (
  target: BlockedTarget
): { title: string; body: string; fix?: 'delete' | 'rollback' } => {
  const status = target.stackStatus ?? '';
  const name = target.stackName;
  if (target.reason === 'foreign-stack') {
    return {
      title: 'Another tool owns a stack with this name',
      body: `Another tool already created stack ${name}. Pick another stage name.`
    };
  }
  if (target.reason === 'identity-mismatch') {
    return {
      title: 'This stack belongs to another project or stage',
      body: `Another project already created stack ${name}. Pick another stage name.`
    };
  }
  if (target.reason === 'incomplete-stack-data') {
    return {
      title: "AWS didn't return full stack details",
      body: `Check again in a moment. If this keeps happening, open ${name} in AWS CloudFormation.`
    };
  }
  if (status === 'DELETE_IN_PROGRESS') {
    return {
      title: 'AWS is still deleting this stack',
      body: 'It takes a few minutes. The wizard keeps checking.'
    };
  }
  if (status.endsWith('_IN_PROGRESS')) {
    return {
      title: 'Another change to this stack is still running',
      body: "The wizard keeps checking until it's done."
    };
  }
  if (['ROLLBACK_COMPLETE', 'ROLLBACK_FAILED', 'CREATE_FAILED'].includes(status)) {
    return {
      title: 'A failed first deploy left this stack behind',
      body: `${name} was never created successfully, and AWS only allows deleting it. Delete it with the command below, then check again.`,
      fix: 'delete'
    };
  }
  if (status === 'DELETE_FAILED') {
    return {
      title: "An earlier stack delete didn't finish",
      body: "AWS couldn't delete a resource in this stack. Check CloudFormation to see which one, fix it, then run the command below and check again.",
      fix: 'delete'
    };
  }
  if (status === 'UPDATE_ROLLBACK_FAILED') {
    return {
      title: 'This stack is stuck after a failed update',
      body: `AWS couldn't roll back the last update of ${name}. Run the command below to finish the rollback, then check again.`,
      fix: 'rollback'
    };
  }
  if (status === 'IMPORT_ROLLBACK_FAILED') {
    return {
      title: 'This stack is stuck after a failed import',
      body: `AWS couldn't undo a resource import into ${name}. Fix it in AWS CloudFormation, then check again.`
    };
  }
  return {
    title: "Stacktape can't update this stack",
    body: `${name} has status ${status || 'unknown'}. Open it in AWS CloudFormation, then check again.`
  };
};
