import { tuiManager } from '@application-services/tui-manager';
import { configManager } from '@domain-services/config-manager';
import { stpErrors } from '@errors';
import { initializeStackServicesForLocalResolve, requiredArg } from '../_utils/initialization';
import { assertStageAwakeFor, bastionOfCommand } from '../_utils/sleeping-stage';
import { getExecutableScriptFunction } from './utils';

export const commandScriptRun = async () => {
  const { args } = await initializeStackServicesForLocalResolve();
  const { assumeRoleOfResource: requestedRole } = args;
  const scriptName = requiredArg(args, 'scriptName');

  const scriptDefinition = configManager?.scripts?.[scriptName];

  const assumeRoleOfResource = requestedRole || scriptDefinition?.properties?.assumeRoleOfResource;

  if (!scriptDefinition) {
    throw stpErrors.e20({ scriptName });
  }

  const { properties } = scriptDefinition as { properties: { connectTo?: string[]; bastionResource?: string } };
  await assertStageAwakeFor({
    needs: [
      ...(properties.connectTo ?? []),
      ...(scriptDefinition.type === 'local-script' ? [] : [bastionOfCommand(properties.bastionResource)])
    ]
  });

  const functionToExecute = getExecutableScriptFunction({
    scriptDefinition: {
      ...scriptDefinition,
      scriptName,
      properties: { ...scriptDefinition.properties, assumeRoleOfResource }
    }
  });

  await functionToExecute({});

  tuiManager.setPendingCompletion({
    success: true,
    message: `SCRIPT "${scriptName}" COMPLETED`,
    links: []
  });
};
