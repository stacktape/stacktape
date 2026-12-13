import { expect, test } from 'bun:test';
import { modelFlagFor, modelsFor } from './models';

test('only a model from the closed list reaches the vendor command line', () => {
  // The wizard posts a model id from the browser; an id the agent's own list does not hold passes no --model at all.
  const cases = [
    ['claude-code', 'claude-opus-5-5', 'claude-opus-5-5'],
    ['claude-code', 'claude-haiku-5-5', 'claude-haiku-5-5'],
    ['claude-code', 'default', undefined],
    ['claude-code', 'claude-opus-5-5 --dangerously-skip-permissions', undefined],
    ['codex', 'gpt-6.2-sol', 'gpt-6.2-sol'],
    ['codex', 'claude-opus-5-5', undefined],
    ['copilot', 'claude-sonnet-5-5', undefined]
  ] as const;
  for (const [provider, modelId, flag] of cases) {
    expect(modelFlagFor(provider, modelId), `${provider} ${modelId}`).toBe(flag);
  }
});

test('the first model is the default the wizard selects', () => {
  expect(modelsFor('claude-code')[0]?.label).toBe('Opus 5.5');
  expect(modelsFor('codex')[0]?.label).toBe('GPT-6.2 Sol');
});
