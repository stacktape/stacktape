import { Select, type SelectOption } from '@stacktape/ui-react/select';
import { useState } from 'react';
import type { WizardAgentOption } from '../../session';

/** Who analyzes the project, as chosen on the first screen, and with which model. */
export type AnalyzerChoice = {
  agents: WizardAgentOption[];
  agentId: string;
  agent: WizardAgentOption | undefined;
  modelId: string;
  /** A coding agent analyzes the code. Otherwise Stacktape does, from manifests and config files only. */
  usesAi: boolean;
  chooseAgent: (id: string) => void;
  chooseModel: (id: string) => void;
};

const isInstalled = (agent: WizardAgentOption) => agent.installed !== false;

/** The one the CLI recommends (its best agent on this machine, or none), otherwise the first that can run. */
export const defaultAnalyzer = (agents: readonly WizardAgentOption[]): string =>
  (agents.find((agent) => agent.recommended === true && isInstalled(agent)) ?? agents.find(isInstalled))?.id ?? 'none';

/** The model an agent starts on: the first of its list. */
export const defaultModel = (agents: readonly WizardAgentOption[], agentId: string): string =>
  agents.find((agent) => agent.id === agentId)?.models[0]?.id ?? '';

export const useAnalyzerChoice = (
  agents: WizardAgentOption[],
  /** What the last analysis used, when the project is analyzed again. */
  last?: { agentId: string; modelId: string }
): AnalyzerChoice => {
  const [agentId, setAgentId] = useState<string>(() => last?.agentId ?? defaultAnalyzer(agents));
  const [modelId, setModelId] = useState<string>(last?.modelId ?? defaultModel(agents, agentId));
  const agent = agents.find((option) => option.id === agentId);
  const models = agent?.models ?? [];
  return {
    agents,
    agentId,
    agent,
    modelId: models.some((model) => model.id === modelId) ? modelId : defaultModel(agents, agentId),
    usesAi: agent !== undefined && agent.id !== 'none',
    chooseAgent: (id) => {
      setAgentId(id);
      setModelId(defaultModel(agents, id));
    },
    chooseModel: setModelId
  };
};

/**
 * Who reads the code, and what that means, in the one line under the picker: where the agent came from, or what is left
 * to the person without one. Each is true before the analysis: the agent may turn out not to be needed at all.
 */
export const analyzerNote = ({ agent }: Pick<AnalyzerChoice, 'agent'>): string | undefined => {
  if (agent === undefined) return undefined;
  if (agent.id === 'none') {
    return "Your code stays on this computer. You fill in what the scan can't work out, and AI won't fix a failed deploy.";
  }
  const found = `We found ${agent.label} on this computer${agent.mostUsed === true ? ', and you use it most' : ''}.`;
  return `${found} It helps read your code, on your own plan.`;
};

/** The agent the CLI recommends. Working without one is what is left when there is none, not a recommendation. */
const isRecommended = (agent: WizardAgentOption) =>
  agent.recommended === true && agent.id !== 'none' && isInstalled(agent);

const picked = (selected: unknown): string | undefined =>
  selected !== null && typeof selected === 'object' && !Array.isArray(selected)
    ? (selected as SelectOption<string>).value
    : undefined;

/** The agent's models, switched off when there is only one. */
export function ModelSelect({
  models,
  modelId,
  isDisabled,
  onChoose
}: {
  models: WizardAgentOption['models'];
  modelId: string;
  isDisabled: boolean;
  onChoose: (id: string) => void;
}) {
  const options: Array<SelectOption<string>> = models.map((model) => ({
    value: model.id,
    label: model.label,
    description: model.description
  }));
  return (
    <Select
      className="w-model-select"
      disabled={isDisabled || options.length <= 1}
      hideLabel
      inlineLabel="Model"
      label="Model"
      name="model"
      onChange={(selected) => {
        const id = picked(selected);
        if (id !== undefined) onChoose(id);
      }}
      options={options}
      reserveMessageSpace={false}
      searchable={false}
      value={options.find((option) => option.value === modelId) ?? null}
    />
  );
}

/**
 * How the project is analyzed: every analyzer the CLI offers in one select (the agents on this machine, Stacktape
 * without AI, and the agents it could use that are not installed, which cannot be picked), and the agent's model. The
 * model keeps its place, switched off, when there is none to choose, so picking an analyzer moves nothing.
 */
export function AnalyzerPicker({ choice, isDisabled }: { choice: AnalyzerChoice; isDisabled: boolean }) {
  if (choice.agents.length === 0) return null;
  const analyzers: Array<SelectOption<string>> = choice.agents.map((agent) => ({
    value: agent.id,
    label: isRecommended(agent) ? (
      <span className="w-analyzer-name">
        {agent.label}
        <span className="w-tape w-analyzer-badge">Recommended</span>
      </span>
    ) : (
      agent.label
    ),
    searchText: isRecommended(agent) ? `${agent.label}, recommended` : agent.label,
    description: agent.mostUsed === true ? `You use it most. ${agent.description}` : agent.description,
    ...(isInstalled(agent) ? {} : { isDisabled: true })
  }));
  return (
    <>
      <Select
        className="w-analyzer-select"
        disabled={isDisabled}
        hideLabel
        inlineLabel={
          // A phone has no room for the whole label beside the agent's name and its badge.
          <>
            <span className="w-analyzer-label">Analyze with</span>
            <span className="w-analyzer-label is-short">With</span>
          </>
        }
        label="Analyze with"
        name="analyzer"
        onChange={(selected) => {
          const id = picked(selected);
          if (id !== undefined) choice.chooseAgent(id);
        }}
        options={analyzers}
        reserveMessageSpace={false}
        searchable={false}
        value={analyzers.find((option) => option.value === choice.agentId) ?? null}
      />
      {choice.agents.some((agent) => agent.models.length > 1) && (
        <ModelSelect
          isDisabled={isDisabled}
          modelId={choice.modelId}
          models={choice.agent?.models ?? []}
          onChoose={choice.chooseModel}
        />
      )}
    </>
  );
}
