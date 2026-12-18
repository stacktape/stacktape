/**
 * Bind an init-wizard deploy to the CloudFormation target the user consented to.
 *
 * The browser check is only explanatory UI. This contract is enforced again inside the deploy
 * child, after that child has loaded the credentials it will actually use and described the stack.
 */

import type { Stack } from '@aws-sdk/client-cloudformation';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { CliError } from '@utils/errors';
import { PARENT_IDENTIFIER_CUSTOM_CF, PARENT_IDENTIFIER_SHARED_GLOBAL } from 'src/config/constants';
import { isFirstDeployOfStack } from '@domain-services/cloudformation-stack-manager/first-deploy';
import { getStackName, getStacktapeStackInfoFromTemplateDescription } from '@stacktape/naming/stacks';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { tagNames } from '@stacktape/naming/tag-names';

export const INIT_TARGET_CHECK_ENV = 'STACKTAPE_INIT_TARGET_CHECK';
export const INIT_TARGET_EXPECTATION_ENV = 'STACKTAPE_INIT_TARGET_EXPECTATION';
export const INIT_TARGET_SCHEMA_VERSION = 'stacktape.init-target.v2' as const;

const UPDATEABLE_STATUSES: ReadonlySet<string> = new Set([
  'CREATE_COMPLETE',
  'UPDATE_COMPLETE',
  'UPDATE_ROLLBACK_COMPLETE',
  'UPDATE_FAILED',
  'IMPORT_COMPLETE',
  'IMPORT_ROLLBACK_COMPLETE'
]);

type TargetIdentity = {
  schemaVersion: typeof INIT_TARGET_SCHEMA_VERSION;
  accountId: string;
  stackName: string;
  projectName: string;
  stage: string;
  region: string;
  /** SHA-256 of the exact authored config bytes the user reviewed. */
  configSha256: string;
};

export type DeployTargetObservation = TargetIdentity &
  (
    | { status: 'absent' }
    | {
        status: 'updateable';
        stackId: string;
        stackStatus: string;
        createdAt?: string;
        updatedAt?: string;
        /** The resources the stack runs now, by the names its configuration gave them. Absent when it does not say. */
        resources?: Array<{ name: string; type: string }>;
      }
    | {
        status: 'blocked';
        reason: 'foreign-stack' | 'identity-mismatch' | 'unsafe-status' | 'incomplete-stack-data';
        stackId?: string;
        stackStatus?: string;
      }
  );

export type DeployTargetExpectation =
  | (TargetIdentity & { expected: 'create' })
  | (TargetIdentity & { expected: 'update'; stackId: string });

const INTERNAL_PARENTS: ReadonlySet<string> = new Set([PARENT_IDENTIFIER_SHARED_GLOBAL, PARENT_IDENTIFIER_CUSTOM_CF]);

const tagValue = (stack: Stack, key: string): string | undefined => stack.Tags?.find((tag) => tag.Key === key)?.Value;

/**
 * The resources a deployed stack holds, from the description Stacktape keeps of itself in the stack's outputs. Names
 * and types only. Undefined for a stack deployed by something older, or one that does not parse.
 */
const deployedResources = (stack: Stack): Array<{ name: string; type: string }> | undefined => {
  const output = stack.Outputs?.find((entry) => entry.OutputKey === outputNames.stackInfoMap())?.OutputValue;
  if (output === undefined) return undefined;
  try {
    const { resources } = JSON.parse(output) as { resources?: Record<string, { resourceType?: unknown }> };
    return Object.entries(resources ?? {}).flatMap(([name, resource]) =>
      // The description also files the stack's own resources under two names of its own, which no configuration has.
      typeof resource?.resourceType === 'string' && !INTERNAL_PARENTS.has(name)
        ? [{ name, type: resource.resourceType }]
        : []
    );
  } catch {
    return undefined;
  }
};

/** Pure classification shared by the browser probe and the mutation-time assertion. */
export const classifyDeployTarget = ({
  accountId,
  projectName,
  stage,
  region,
  configSha256,
  stack
}: {
  accountId: string;
  projectName: string;
  stage: string;
  region: string;
  configSha256: string;
  stack: Stack | null | undefined;
}): DeployTargetObservation => {
  const identity: TargetIdentity = {
    schemaVersion: INIT_TARGET_SCHEMA_VERSION,
    accountId,
    stackName: getStackName(projectName, stage),
    projectName,
    stage,
    region,
    configSha256
  };
  if (stack == null) return { ...identity, status: 'absent' };

  const stackId = stack.StackId;
  const stackStatus = stack.StackStatus;
  if (stackId === undefined || stackStatus === undefined || stack.StackName !== identity.stackName) {
    return {
      ...identity,
      status: 'blocked',
      reason: 'incomplete-stack-data',
      ...(stackId === undefined ? {} : { stackId }),
      ...(stackStatus === undefined ? {} : { stackStatus })
    };
  }

  const described = getStacktapeStackInfoFromTemplateDescription(stack.Description ?? '');
  if (described.projectName === '' || described.stage === '') {
    return { ...identity, status: 'blocked', reason: 'foreign-stack', stackId, stackStatus };
  }
  const taggedProject = tagValue(stack, tagNames.projectName());
  const taggedStage = tagValue(stack, tagNames.stage());
  if (
    described.projectName !== projectName ||
    described.stage !== stage ||
    taggedProject !== projectName ||
    taggedStage !== stage
  ) {
    return { ...identity, status: 'blocked', reason: 'identity-mismatch', stackId, stackStatus };
  }
  if (!UPDATEABLE_STATUSES.has(stackStatus)) {
    return { ...identity, status: 'blocked', reason: 'unsafe-status', stackId, stackStatus };
  }
  // An earlier first deploy that failed after creating the artifact resources leaves a stack that holds nothing of the
  // application. Deploying is the stage's first deploy, so the user approves creating it, not updating it.
  if (isFirstDeployOfStack(stack)) return { ...identity, status: 'absent' };
  const resources = deployedResources(stack);
  return {
    ...identity,
    status: 'updateable',
    stackId,
    stackStatus,
    ...(resources === undefined ? {} : { resources }),
    ...(stack.CreationTime === undefined ? {} : { createdAt: stack.CreationTime.toISOString() }),
    ...(stack.LastUpdatedTime === undefined ? {} : { updatedAt: stack.LastUpdatedTime.toISOString() })
  };
};

const expectationError = (message: string): never => {
  throw new CliError({
    category: 'STACK',
    code: 'INIT_STACK_EXPECTATION_MISMATCH',
    message,
    hints: 'Go back to the wizard and click Deploy again to recheck the stack before deploying.'
  });
};

/** Hash the config as bytes so YAML/TypeScript formatting changes invalidate deploy consent too. */
export const readDeployConfigSha256 = async (configPath: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(configPath))
    .digest('hex');

export const parseDeployTargetExpectation = (raw: string | undefined): DeployTargetExpectation | undefined => {
  if (raw === undefined || raw === '') return undefined;
  try {
    const value = JSON.parse(raw) as Partial<DeployTargetExpectation>;
    const nonEmptyString = (candidate: unknown): candidate is string =>
      typeof candidate === 'string' && candidate.trim().length > 0;
    if (
      value.schemaVersion !== INIT_TARGET_SCHEMA_VERSION ||
      !nonEmptyString(value.accountId) ||
      !nonEmptyString(value.stackName) ||
      !nonEmptyString(value.projectName) ||
      !nonEmptyString(value.stage) ||
      !nonEmptyString(value.region) ||
      typeof value.configSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.configSha256) ||
      (value.expected !== 'create' && value.expected !== 'update') ||
      (value.expected === 'update' && !nonEmptyString(value.stackId))
    ) {
      return expectationError(
        "Couldn't verify the stack check, so nothing was deployed. Click Deploy again to recheck the stack."
      );
    }
    return value as DeployTargetExpectation;
  } catch (error) {
    if (error instanceof CliError) throw error;
    return expectationError(
      "Couldn't read the stack check, so nothing was deployed. Click Deploy again to recheck the stack."
    );
  }
};

/** Refuse any create/update transition other than the exact observation the user approved. */
export const assertDeployTargetExpectation = ({
  expectation,
  observation
}: {
  expectation: DeployTargetExpectation | undefined;
  observation: DeployTargetObservation;
}): void => {
  // Ordinary CLI deploys retain their existing interactive/change-plan behavior. The additional
  // expectation exists only for the init wizard's noninteractive child.
  if (expectation === undefined) return;
  for (const key of ['accountId', 'stackName', 'projectName', 'stage', 'region'] as const) {
    if (expectation[key] !== observation[key]) {
      return expectationError(
        "Couldn't deploy because the AWS account, stack, project, stage or region changed. Press Deploy again to check."
      );
    }
  }
  if (expectation.configSha256 !== observation.configSha256) {
    return expectationError(
      "Couldn't deploy because the config file changed after review. Click Deploy again to recheck."
    );
  }
  if (observation.status === 'blocked') {
    return expectationError(
      "Couldn't deploy because this stack is blocked. Click Deploy again to see why on the Deploy step."
    );
  }
  if (expectation.expected === 'create') {
    if (observation.status !== 'absent') {
      return expectationError(
        "Couldn't deploy because a stack with this name now exists. Click Deploy again to recheck it."
      );
    }
    return;
  }
  if (expectation.expected === 'update') {
    if (observation.status !== 'updateable' || observation.stackId !== expectation.stackId) {
      return expectationError(
        "Couldn't deploy because this stack changed after review. Click Deploy again to recheck it."
      );
    }
    return;
  }
};
