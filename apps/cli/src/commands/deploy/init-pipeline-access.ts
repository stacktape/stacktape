/** Command-only half of the init wizard's pipeline access, for an AWS account connected to Stacktape. */

import { globalStateManager } from '@application-services/global-state-manager';
import { CliError } from '@utils/errors';
import {
  pipelineIamClient,
  setUpPipelineAccess,
  pipelineAccessRequestSchema,
  type PipelineAccessOutcome
} from '../../init/cicd/pipeline-access';
import { loadUserCredentials } from '../_utils/initialization';

/** Creates what the wizard showed and the person agreed to, with the credentials a deploy to this account gets. */
export const setUpPipelineAccessWithDeployCredentials = async (request: string): Promise<PipelineAccessOutcome> => {
  const { plan, newKey } = pipelineAccessRequestSchema.parse(JSON.parse(request));
  await loadUserCredentials();
  const { name, awsAccountId } = globalStateManager.targetAwsAccount;
  if (awsAccountId !== plan.accountId) {
    throw new CliError({
      category: 'CREDENTIALS',
      code: 'INIT_PIPELINE_ACCESS_ACCOUNT_MISMATCH',
      message: `The credentials are for AWS account ${awsAccountId}, not ${plan.accountId}, so nothing was created.`
    });
  }
  const client = pipelineIamClient(async () => globalStateManager.credentials);
  return setUpPipelineAccess({ plan, newKey, client, awsAccount: name });
};
