/**
 * Which models a user may pick, per agent. The first is the one the wizard selects.
 *
 * A closed list, defined here and never assembled from anything the browser sends. The wizard shows
 * these and posts back an id; only an id found in the list travels to a command line. A free-text
 * model field would be one typo away from an argument the vendor CLI misreads and one hostile page
 * away from something worse.
 *
 * Each id is the vendor's full model id, not an alias like `opus`, so the label stays true whatever
 * version of the agent is installed. The cost: this list needs an update when a vendor ships a new model.
 */

import type { AgentProviderId } from './transport';

export type SelectableModel = {
  /** Passed as `--model`. */
  id: string;
  label: string;
  description: string;
};

const MODELS_BY_PROVIDER: Readonly<Record<string, readonly SelectableModel[]>> = {
  'claude-code': [
    { id: 'claude-opus-5-5', label: 'Opus 5.5', description: 'Most careful and slowest' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', description: 'Faster than Opus, more careful than Haiku' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5', description: 'Fastest and cheapest' }
  ],
  // From `codex debug models`.
  codex: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', description: 'Standard Codex model' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', description: 'Faster and cheaper than Sol' }
  ]
};

/** The models offered for an agent; none for one we have no list for. */
export const modelsFor = (providerId: AgentProviderId | string): readonly SelectableModel[] =>
  MODELS_BY_PROVIDER[providerId] ?? [];

/** The `--model` value for a chosen id, or undefined when the list does not hold it. */
export const modelFlagFor = (providerId: AgentProviderId | string, modelId: string): string | undefined =>
  modelsFor(providerId).find((model) => model.id === modelId)?.id;
