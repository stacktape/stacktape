import { tuiManager } from '@application-services/tui-manager';
import { validateProjectName } from '@utils/validator';
import { argumentOrPrompt } from '../_utils/argument-or-prompt';
import { captureCommandArgs, initializeControlPlaneOperation } from '../_utils/initialization';

export const commandProjectCreate = async () => {
  const args = captureCommandArgs();
  const name = await argumentOrPrompt({
    argName: 'projectName',
    value: args.projectName,
    ask: () =>
      tuiManager.promptText({
        message: 'Project name:',
        description: '(use lowercase letters, numbers, and dashes only)'
      })
  });

  validateProjectName(name);

  const { apiClient } = await initializeControlPlaneOperation({ args });
  const project = await apiClient.createProject({
    name,
    region: args.region
  });

  tuiManager.success(`Project ${tuiManager.makeBold(project.name)} created.`);
  tuiManager.info(`Project ID: ${project.id}`);

  return project;
};
