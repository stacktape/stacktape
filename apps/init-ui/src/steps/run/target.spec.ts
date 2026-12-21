import { describe, expect, it } from 'bun:test';
import type { WizardState } from '../../session';
import { nextStackCommand } from './target';

const state = (yaml: string): WizardState => ({
  phase: 'reviewing',
  projectName: 'shop',
  timeline: [],
  answers: {},
  deployment: { status: 'succeeded', stage: 'dev', region: 'eu-west-1', commandLine: '', events: [], lines: [] },
  configFile: { path: '/project/stacktape.yml', filename: 'stacktape.yml', format: 'yaml' },
  composition: {
    resources: {},
    provenance: {},
    gaps: [],
    unsetSettings: [],
    deployable: true,
    configText: { yaml, typescript: '' }
  }
});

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
