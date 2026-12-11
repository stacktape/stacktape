import { expect, test } from 'bun:test';
import { isModelRefused } from './AnalyzeFailedStep';

test('a refused model is told apart from everything else that stops an agent', () => {
  const refused = [
    "There's an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it.",
    'Claude Opus is not available with the Claude Pro plan. If you have updated your subscription plan recently, run /login.',
    "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account.",
    "The 'gpt-6.2-sol' model requires a newer version of Codex."
  ];
  const other = [
    'Claude Code exited with 1: Credit balance is too low.',
    'Codex timed out.',
    "Codex read the project but didn't return a result.",
    'Codex exited with 1: Error: stream disconnected before completion'
  ];
  for (const message of refused) expect(isModelRefused(message), message).toBe(true);
  for (const message of other) expect(isModelRefused(message), message).toBe(false);
});
