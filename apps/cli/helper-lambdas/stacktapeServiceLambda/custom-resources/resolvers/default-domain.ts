import type { ServiceLambdaResolver } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { StpServiceCustomResourceProperties } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { requireEnv } from '@helper-lambdas/stacktapeServiceLambda/utils';
import { AwsIdentityProtectedClient } from '@stacktape-api/aws-identity-protected';

export const defaultDomain: ServiceLambdaResolver<StpServiceCustomResourceProperties['defaultDomain']> = async (
  currentProps,
  _previousProps,
  operation,
  physicalResourceId
) => {
  const apiUrl = process.env.STACKTAPE_TRPC_API_ENDPOINT;
  const domainName = currentProps.domainName;
  if (operation === 'Create' || operation === 'Update') {
    if (!apiUrl) {
      throw new Error(
        `The default domain ${domainName} needs the Stacktape Console, and this stack is not connected to it. Add customDomains with your own domain, or connect the stack to the Console (stacktape connect) and deploy again.`
      );
    }
    const awsIdentityProtectedClient = new AwsIdentityProtectedClient();
    await awsIdentityProtectedClient.init({
      credentials: await defaultProvider()(),
      region: requireEnv('AWS_REGION'),
      apiUrl
    });
    await awsIdentityProtectedClient.upsertDefaultDomainDnsRecord.mutate({
      domainName,
      region: requireEnv('AWS_REGION'),
      stackName: requireEnv('STACK_NAME'),
      targetInfo: currentProps.targetInfo as any,
      version: Number(currentProps.version)
    });

    return {
      data: {},
      physicalResourceId: domainName
    };
  }
  // A delete never fails: the DNS record is in Stacktape's zone, not in the stack, and a failed delete here would leave
  // the stack impossible to delete. Without the Console the record was never created.
  if (!apiUrl) {
    console.info(`The stack is not connected to the Stacktape Console, so ${domainName} has no DNS record to remove.`);
    return { data: {}, physicalResourceId };
  }
  try {
    const awsIdentityProtectedClient = new AwsIdentityProtectedClient();
    await awsIdentityProtectedClient.init({
      credentials: await defaultProvider()(),
      region: requireEnv('AWS_REGION'),
      apiUrl
    });
    await awsIdentityProtectedClient.deleteDefaultDomainDnsRecord.mutate({
      domainName,
      region: requireEnv('AWS_REGION'),
      stackName: requireEnv('STACK_NAME'),
      targetInfo: currentProps.targetInfo as any,
      version: Number(currentProps.version)
    });
  } catch (error) {
    console.warn(`Could not remove the DNS record of ${domainName}; the stack is deleted anyway.`, error);
  }

  return { data: {}, physicalResourceId };
};
