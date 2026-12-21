import type { Intrinsic } from '@stacktape/cloudformation/intrinsics';
import type { EnvironmentVar, StpIamRoleStatement } from '@stacktape/config/shared';

/**
 * A statement Stacktape builds itself. Unlike a statement written in the config, its `Resource` can be a single ARN or
 * a CloudFormation intrinsic.
 */
export type ResolvedIamRoleStatement = Omit<StpIamRoleStatement, 'Resource'> & {
  Resource: string | Intrinsic | (string | Intrinsic)[];
};

/**
 * An environment variable Stacktape sets itself. Unlike one written in the config, its value can be a CloudFormation
 * intrinsic that the deploy resolves.
 */
export type ResolvedEnvironmentVar = Omit<EnvironmentVar, 'value'> & {
  value: EnvironmentVar['value'] | Intrinsic;
};
