import type { ServiceLambdaResolver } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { StpServiceCustomResourceProperties } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import { randomBytes } from 'node:crypto';

/**
 * A random value generated once, when the resource is created, and returned as the `value` attribute without being
 * echoed in CloudFormation's output. Its properties never change, so CloudFormation keeps the value for the life of
 * the stack. An update (only if Stacktape ever changes the properties) generates a new value, which every resource
 * referencing it receives in the same deployment.
 */
export const generatedSecret: ServiceLambdaResolver<StpServiceCustomResourceProperties['generatedSecret']> = async (
  currentProps,
  _previousProps,
  operation,
  physicalResourceId
) => {
  if (operation === 'Delete') {
    return { data: {}, physicalResourceId };
  }
  return {
    data: { value: randomBytes(32).toString('base64url') },
    physicalResourceId: physicalResourceId ?? `stp-generated-secret-${currentProps.purpose}`,
    noEcho: true
  };
};
