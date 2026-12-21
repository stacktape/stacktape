import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { requireAwsField } from 'src/aws/response';
import { runBastionSsmShellSession } from '@utils/ssm-session';
import { initializeStackServicesForWorkingWithDeployedStack } from '../_utils/initialization';
import { assertStageAwakeFor, bastionOfCommand } from '../_utils/sleeping-stage';

export const commandBastionSession = async () => {
  const { args, stackContext } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: false,
    commandRequiresConfig: false
  });

  const { bastionResource } = args;

  await assertStageAwakeFor({ needs: [bastionOfCommand(bastionResource)] });

  const { bastionInstanceId } = deployedStackOverviewManager.resolveBastionInstanceInfo(bastionResource);

  await runBastionSsmShellSession({
    instanceId: requireAwsField(bastionInstanceId, 'InstanceId'),
    region: stackContext.region
  });
};
