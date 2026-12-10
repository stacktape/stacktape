import type { StacktapeFeature } from '@helper-lambdas/stage-runtime/contracts';
import { camelCase, pascalCase } from 'change-case';

/**
 * The names of what Stacktape adds to a stack for a feature that acts inside it.
 *
 * They live in a namespace of their own. A user's resource name is alphanumeric, so a name with an underscore can never
 * be one, and the AWS names built from it (`<stack>-stp_stagePower`) can never be the name of a user's function in any
 * stack. No prefix is banned for users: a stack with a resource called `stpSomething` keeps deploying.
 *
 * CloudFormation logical IDs have no such character, so `stp_stagePower` and a user's `stpStagePower` would both give
 * `StpStagePowerFunction`. `findUserResourceWithSameLogicalIds` catches that when the feature is turned on.
 */
export const INTERNAL_RESOURCE_NAME_PREFIX = 'stp_';

/** The Stacktape resource name of a feature's workflow: its key in the stack info, and what `workflow runs` takes. */
export const internalWorkflowResourceName = (feature: StacktapeFeature) =>
  `${INTERNAL_RESOURCE_NAME_PREFIX}${camelCase(feature)}`;

export const STAGE_CHECK_RESOURCE_NAME = 'stp_stageCheck';

/** Regions where AWS does not offer Lambda durable functions, which every internal workflow is. */
export const REGIONS_WITHOUT_DURABLE_FUNCTIONS = ['me-south-1'];

export const isInternalResourceName = (name: string) => name.startsWith(INTERNAL_RESOURCE_NAME_PREFIX);

/**
 * The user resource whose CloudFormation logical IDs would be the same as an internal resource's, if there is one.
 * Logical IDs are built from the PascalCase of the resource name, which drops the underscore.
 */
export const findUserResourceWithSameLogicalIds = ({
  internalNames,
  userResourceNames
}: {
  internalNames: string[];
  userResourceNames: string[];
}): { userResourceName: string; internalName: string } | undefined => {
  for (const internalName of internalNames) {
    const userResourceName = userResourceNames.find((name) => pascalCase(name) === pascalCase(internalName));
    if (userResourceName) return { userResourceName, internalName };
  }
  return undefined;
};
