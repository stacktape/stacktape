import type { InvokeLambdaReturnValue } from 'src/aws/lambda';
import type { StpDeploymentScript } from '@domain-services/config-manager/resolved-types/deployment-script';
import type { StpResourceType } from '@domain-services/config-manager/resolved-types/resources';
import { operationProgress } from '@application-services/operation-manager';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { CliError } from '@utils/errors';
import { stpErrors } from '@errors';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { buildAndUpdateFunctionCode } from '../_utils/fn-deployment';
import { initializeStackServicesForHotSwapDeploy, requiredArg } from '../_utils/initialization';
import { assertStageAwakeFor } from '../_utils/sleeping-stage';

export const commandDeploymentScriptRun = async () => {
  const { args, stackContext } = await initializeStackServicesForHotSwapDeploy();
  const resourceName = requiredArg(args, 'resourceName');

  validateCorrectResourceExistence({
    resourceName,
    resourceType: 'deployment-script',
    stackName: stackContext.stackName
  });

  const deploymentScript = configManager.deploymentScripts.find(({ name }) => name === resourceName);
  if (!deploymentScript) {
    throw new Error(`The configuration has no deployment script \`${resourceName}\`.`);
  }
  await assertStageAwakeFor({ needs: deploymentScript.connectTo ?? [] });
  const { lambdaArn } = await buildAndUpdateFunctionCode(deploymentScript._nestedResources.scriptFunction.name);

  const [scriptParametersResolvedLocally] = await Promise.all([
    configManager.resolveDirectives<NonNullable<StpDeploymentScript['parameters']>>({
      itemToResolve: deploymentScript.parameters || {},
      resolveRuntime: true,
      useLocalResolve: true
    })
  ]);

  const runDeploymentScriptActivity = operationProgress.start({
    kind: 'RUN_DEPLOYMENT_SCRIPT',
    title: `Running deployment script ${resourceName}`
  });
  const response = await awsSdkManager.lambda.invoke({
    lambdaResourceName: lambdaArn,
    payload: scriptParametersResolvedLocally
  });
  const resultMessage = getScriptResultMessage({ stpResourceName: resourceName, response });
  if (response.FunctionError) {
    const error = new CliError({ category: 'SCRIPT', code: 'DEPLOYMENT_SCRIPT_FAILED', message: resultMessage });
    runDeploymentScriptActivity.fail(error, { message: resultMessage });
    throw error;
  }
  runDeploymentScriptActivity.succeed({ message: resultMessage });
  return { success: true, returnedPayload: response.Payload };
};

const getScriptResultMessage = ({
  stpResourceName,
  response
}: {
  stpResourceName: string;
  response: InvokeLambdaReturnValue;
}) => {
  let formattedJsonResponse;
  try {
    formattedJsonResponse = JSON.stringify(JSON.parse(response.Payload), null, 2);
  } catch {
    // do nothing
  }
  if (response.FunctionError) {
    return `Failed. Error from ${stpResourceName}:\n${formattedJsonResponse || response.Payload}`;
  }
  return `Succeeded. Payload:\n${formattedJsonResponse || response.Payload}`;
};

const validateCorrectResourceExistence = ({
  resourceName,
  resourceType,
  stackName
}: {
  resourceName: string;
  resourceType: StpResourceType;
  stackName: string;
}) => {
  const { resource } = configManager.findResourceInConfig({ nameChain: resourceName });
  if (!resource || resource.type !== 'deployment-script') {
    throw stpErrors.e5({ resourceName, resourceType });
  }

  const deployedStpResource = deployedStackOverviewManager.getStpResource({ nameChain: resourceName });
  if (!deployedStpResource || deployedStpResource.resourceType !== resourceType) {
    throw stpErrors.e6({ resourceName, resourceType, stackName });
  }
};
