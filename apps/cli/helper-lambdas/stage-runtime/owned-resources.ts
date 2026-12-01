/**
 * The check in code for an action that IAM cannot limit to a resource (`allowUnscopedActions` in the CLI).
 *
 * The role of such an action reaches every resource of the account, so the workflow itself must make sure the target is
 * one of its stack's. The identifiers come from the feature's entry in the settings record, which only a deploy
 * writes: never from the run's input, and never from a list or describe call, which also returns other stacks'
 * resources.
 */

/** The workflow was about to act on something its stack does not own. Not a back-off: this is a bug or a forged request. */
export class NotOwnedResourceError extends Error {
  constructor(target: string) {
    super(`"${target}" is not a resource the deploy listed for this feature, so it is not changed.`);
  }
}

/**
 * Throws unless `target` is exactly one of `owned`. Call it right before every call of an unscoped action:
 *
 * ```ts
 * assertOwnedResource(settings.scalableTargetIds, resourceId);
 * await autoScaling.send(new RegisterScalableTargetCommand({ ResourceId: resourceId, ... }));
 * ```
 *
 * Whole identifiers are compared, never prefixes: `service/app-prod/api` does not cover `service/app-prod-eu/api`.
 */
export const assertOwnedResource = (owned: readonly string[] | undefined, target: string) => {
  if (!owned?.includes(target)) throw new NotOwnedResourceError(target);
};
