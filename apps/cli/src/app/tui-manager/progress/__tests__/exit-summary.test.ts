import { beforeEach, describe, expect, test } from 'bun:test';
import { stripVTControlCharacters } from 'node:util';
import { operationProgress } from '@application-services/operation-manager';
import { renderExitSummaryLines } from '../exit-summary';
import { tuiState } from '../state';

const previewSession = () => {
  tuiState.setHeader({ projectName: 'app', stageName: 'dev', region: 'eu-west-1', action: 'PREVIEWING CHANGES' });
  tuiState.setCurrentPhase('INITIALIZE');
  operationProgress.start({ kind: 'LOAD_CONFIG_FILE', title: 'Loading configuration' }).succeed();
};

const plainLines = () => renderExitSummaryLines(tuiState.getSnapshot()).map((line) => stripVTControlCharacters(line));

beforeEach(() => {
  tuiState.reset();
});

describe('renderExitSummaryLines', () => {
  test('reports a phase left running as failed', () => {
    previewSession();

    expect(plainLines()).toContain('✗ Change preview failed');
  });

  test('prints nothing for a command that closed its phase and prints its own result, as diff does', () => {
    previewSession();
    tuiState.finishCurrentPhase();

    expect(plainLines()).toEqual([]);
  });
});
