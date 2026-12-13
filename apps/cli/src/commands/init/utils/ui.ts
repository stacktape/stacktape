import { tuiManager } from '@application-services/tui-manager';

export type InitConfigFormat = 'yaml' | 'typescript';

export const printInitPreflight = ({ projectName }: { projectName: string }) => {
  tuiManager.printBox({
    title: `Set up ${projectName}`,
    lines: ['This downloads the starter from GitHub with its config. Nothing is deployed.']
  });
};

export const promptConfigFormat = async ({
  defaultValue,
  message = 'Configuration format:'
}: {
  defaultValue?: InitConfigFormat;
  message?: string;
} = {}): Promise<InitConfigFormat> => {
  const selected = await tuiManager.promptSelect({
    message,
    options: [
      {
        label: defaultValue === 'typescript' ? 'TypeScript (Recommended)' : 'TypeScript',
        value: 'typescript',
        description: 'stacktape.ts, with type checks and autocomplete'
      },
      {
        label: defaultValue === 'yaml' ? 'YAML (Recommended)' : 'YAML',
        value: 'yaml',
        description: 'stacktape.yml, plain config file'
      }
    ],
    defaultValue
  });

  return selected as InitConfigFormat;
};
