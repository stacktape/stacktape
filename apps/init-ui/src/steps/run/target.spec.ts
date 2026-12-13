import { describe, expect, it } from 'bun:test';
import type { WizardState } from '../../session';
import { nextStackCommand } from './target';

const state = (yaml: string): WizardState =>
  ({
    projectName: 'shop',
    deployment: { stage: 'dev', region: 'eu-west-1' },
    configFile: { filename: 'stacktape.yml', format: 'yaml' },
    composition: { configText: { yaml, typescript: '' } }
  }) as unknown as WizardState;

describe('the command for the next deploy', () => {
  it('needs only the stage when the file names the project and the region', () => {
    expect(nextStackCommand('deploy', state('projectName: shop\nregion: eu-west-1\n'))).toEndWith(
      ' deploy --stage dev'
    );
  });

  it('spells the rest out when the file does not', () => {
    const command = nextStackCommand('deploy', state('resources: {}\n'));
    expect(command).toContain('--project shop');
    expect(command).toContain('--region eu-west-1');
  });
});
