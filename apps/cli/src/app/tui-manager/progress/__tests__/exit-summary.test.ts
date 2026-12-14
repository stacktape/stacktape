import { beforeEach, describe, expect, test } from 'bun:test';
import { stripVTControlCharacters } from 'node:util';
import { renderExitSummaryLines } from '../exit-summary';
import { tuiState } from '../state';

const previewSession = () => {
  tuiState.setHeader({ projectName: 'app', stageName: 'dev', region: 'eu-west-1', action: 'PREVIEWING CHANGES' });
  tuiState.setCurrentPhase('INITIALIZE');
  tuiState.startEvent({ eventType: 'LOAD_CONFIG_FILE', description: 'Loading configuration' });
  tuiState.finishEvent({ eventType: 'LOAD_CONFIG_FILE' });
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
