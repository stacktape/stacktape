import { tuiManager } from '@application-services/tui-manager';
import { argumentOrPrompt } from '../_utils/argument-or-prompt';
import { captureCommandArgs, initializeControlPlaneOperation } from '../_utils/initialization';

export const commandOrgCreate = async () => {
  const args = captureCommandArgs();
  const organizationName = await argumentOrPrompt({
    argName: 'organizationName',
    value: args.organizationName,
    ask: () =>
      tuiManager.promptText({ message: 'Organization name:', description: '(name of the organization to create)' })
  });

  const { apiClient } = await initializeControlPlaneOperation({ args });
  const result = await apiClient.createOrganization({ name: organizationName });

  tuiManager.success(`Organization ${tuiManager.makeBold(result.organization.name)} created.`);
  tuiManager.info(`Organization ID: ${result.organization.id}`);
  tuiManager.info(`Organization API key: ${result.apiKey}`);

  return result;
};
