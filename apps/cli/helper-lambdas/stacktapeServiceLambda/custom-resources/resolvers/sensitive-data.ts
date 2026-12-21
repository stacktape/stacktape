import type { ServiceLambdaResolver } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { StpServiceCustomResourceProperties } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import {
  AddTagsToResourceCommand,
  DeleteParametersCommand,
  ParameterType,
  PutParameterCommand,
  ResourceTypeForTagging,
  SSMClient
} from '@aws-sdk/client-ssm';
import { tagNames } from '@stacktape/naming/tag-names';
import { chunkArray } from '@utils/misc';
import { pRateLimit } from 'p-ratelimit';

export const sensitiveData: ServiceLambdaResolver<StpServiceCustomResourceProperties['sensitiveData']> = async (
  currentProps,
  previousProps,
  operation
) => {
  const ssmClient = new SSMClient({});
  const limiter = pRateLimit({
    interval: 1000, // 1s
    rate: 10 // 10 API calls per interval
  });
  /**
   * Deletes the stack's parameters, at most 10 per request (the `DeleteParameters` limit), and returns once all are
   * gone. A Lambda is frozen after its handler returns, so a delete still in flight then may never happen.
   * A parameter that is already gone counts as deleted: `DeleteParameters` lists it instead of failing. Any other
   * error fails the operation, so a stack delete or update never reports success while the stack's secrets remain.
   */
  const deleteParameters = async (names: string[]) => {
    await Promise.all(
      chunkArray(names, 10).map(async (chunk) => {
        console.info(`deleting parameters: ${chunk.join(', ')}...`);
        const { InvalidParameters } = await limiter(() =>
          ssmClient.send(new DeleteParametersCommand({ Names: chunk }))
        );
        if (InvalidParameters?.length) {
          console.info(`parameters already deleted: ${InvalidParameters.join(', ')}`);
        }
        console.info(`deleting parameters: ${chunk.join(', ')} - SUCCESS`);
      })
    );
  };
  if (operation === 'Create' || operation === 'Update') {
    // creating new/updating existing parameters
    await Promise.all(
      currentProps.map(async ({ ssmParameterName, value }) => {
        console.info(`putting parameter ${ssmParameterName}...`);
        await limiter(() =>
          ssmClient.send(
            new PutParameterCommand({
              Name: ssmParameterName,
              Value: `${value}`,
              Type: ParameterType.SECURE_STRING,
              Overwrite: true
            })
          )
        );
        console.info(`putting parameter ${ssmParameterName} - SUCCESS`);
        console.info(`tagging parameter ${ssmParameterName}...`);
        await limiter(() =>
          ssmClient.send(
            new AddTagsToResourceCommand({
              ResourceId: ssmParameterName,
              ResourceType: ResourceTypeForTagging.PARAMETER,
              Tags: [
                { Key: tagNames.globallyUniqueStackHash(), Value: process.env.GLOBALLY_UNIQUE_STACK_HASH },
                { Key: tagNames.stackName(), Value: process.env.STACK_NAME }
              ]
            })
          )
        );
        console.info(`tagging parameter ${ssmParameterName} - SUCCESS`);
      })
    );
    if (operation === 'Update') {
      // An update that introduces `sensitiveData` for the first time has no previous parameters to clean up.
      const parameterNamesToBeDeleted = (previousProps ?? [])
        .filter(
          ({ ssmParameterName }) =>
            !currentProps.find(({ ssmParameterName: currSSMParamName }) => currSSMParamName === ssmParameterName)
        )
        .map(({ ssmParameterName }) => ssmParameterName);
      await deleteParameters(parameterNamesToBeDeleted);
    }
  }
  if (operation === 'Delete') {
    await deleteParameters(currentProps.map(({ ssmParameterName }) => ssmParameterName));
  }
  return { data: {} };
};
