import { resourcesOf } from '../../config-resources';
import type { DeployModel } from '../../deploy-model';
import type { WizardState } from '../../session';
import { isRollingBack } from './run-state';

type Deployment = NonNullable<WizardState['deployment']>;

/**
 * What a deploy that stopped leaves on AWS.
 *
 * - `nothing`: it stopped before AWS changed the app; see `preparedText` for what it had prepared by then.
 * - `removed`: a first deploy failed, and AWS deletes the app it was creating; see `preparedText` for the rest.
 * - `restored`: an update failed, and AWS puts the version from before back.
 * - `kept`: the failed attempt's resources stay for the next one.
 * - `live`: the new version is deployed; a step after it failed.
 * - `unknown`: nothing watched AWS to the end, so it may still be working.
 */
export type Aftermath = 'nothing' | 'removed' | 'restored' | 'kept' | 'live' | 'unknown';

/** The person stopped the deploy (Ctrl+C in the terminal). */
export const wasInterrupted = (deployment: Deployment): boolean => deployment.outcome?.code === 'USER_INTERRUPTION';

/** Whether CloudFormation had been asked to create or update the stack. */
export const reachedAws = (model: DeployModel): boolean => hasStarted(model, 'DEPLOY');

/** A deploy in progress lists every phase ahead of it, so being listed is not being reached. */
const hasStarted = (model: DeployModel, id: string): boolean =>
  model.phases.some((phase) => phase.id === id && phase.status !== 'pending' && phase.status !== 'skipped');

/**
 * The wizard deploys with automatic rollback, so a stack that failed is deleted (a first deploy) or put back (an
 * update). The CLI reports the failure when that begins and does not watch it end, hence the present tense above. A
 * deploy that stopped for any other reason (its credentials ran out half-way, it was interrupted) leaves AWS working.
 */
export const aftermathOf = (deployment: Deployment, model: DeployModel, update: boolean): Aftermath => {
  const code = deployment.outcome?.code;
  if (code === 'AFTER_DEPLOY_HOOK_FAILED') return 'live';
  if (deployment.keptPartialProgress === true) return 'kept';
  if (!reachedAws(model)) return 'nothing';
  if (hasStarted(model, 'POST_DEPLOY')) return 'live';
  if (isRollingBack(model) || code === 'STACK_ERROR') return update ? 'restored' : 'removed';
  return 'unknown';
};

/**
 * What a deploy prepares on AWS before the app, outside its stack: the secrets (the database passwords it makes
 * included) and a place for the build. A rollback keeps the secrets, and the CLI's own cleanup of the build files can
 * fall short, so neither is ever said to be gone. The terminal says the same when `stacktape init` ends.
 */
export const preparedText = (state: WizardState, model: DeployModel): string | undefined => {
  const prepared = [
    ...(JSON.stringify(resourcesOf(state)).includes('$Secret(') ? ['secrets ($0.40/month each)'] : []),
    ...(hasStarted(model, 'BUILD_AND_PACKAGE') ? ['build files'] : [])
  ].join(' and ');
  return prepared === ''
    ? undefined
    : `${prepared.charAt(0).toUpperCase()}${prepared.slice(1)} prepared on AWS may still exist.`;
};

/**
 * The session once `stacktape init` has ended. An agent that was fixing a failed attempt stopped with it, so that
 * attempt simply failed; a fix it had already made is in the file, for the next deploy.
 */
export const leftBehind = (state: WizardState): WizardState => {
  const { deployment } = state;
  if (deployment?.status !== 'repairing') return state;
  const repairs = deployment.repairs ?? [];
  const fix = deployment.repairStep === 'waiting' ? repairs.at(-1) : undefined;
  return {
    ...state,
    deployment: {
      ...deployment,
      status: 'failed',
      ...(fix === undefined ? {} : { repairs: [...repairs.slice(0, -1), { ...fix, needsApproval: true as const }] })
    }
  };
};

/** The stack's page in the AWS console: found by its name, so it opens before the stack's ID is known. */
export const cloudFormationUrl = (stackName: string, region: string): string =>
  `https://${region}.console.aws.amazon.com/cloudformation/home?region=${region}#/stacks?filteringText=${encodeURIComponent(stackName)}`;
