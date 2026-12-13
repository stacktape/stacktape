import { Button } from '@stacktape/ui-react/button';
import { type ReactNode, useState } from 'react';
import { BiChevronRight } from 'react-icons/bi';
import { cli } from '../deploy-commands';
import type { WizardState } from '../session';
import { ModelSelect } from './start/analyzer';

/**
 * "Claude Code exited with 1: Credit balance is too low." → who stopped, what it said, and its exit code.
 *
 * The CLI words an agent that stops as "<agent> exited with <code>: <its own output>"; an older wording is
 * "<agent> exited before it finished (exit code <code>): <output>". Anything else is kept whole as what it said.
 */
export const analysisError = (error: string): { said: string; exitCode?: string } => {
  const match = /^.+? exited (?:before it finished )?(?:\(exit code (\d+)\)|with (\d+))\s*:?\s*([\s\S]*)$/.exec(
    error.trim()
  );
  if (match === null) return { said: error.trim() };
  const said = match[3]!.trim();
  const exitCode = match[1] ?? match[2];
  return { said, ...(exitCode === undefined ? {} : { exitCode }) };
};

/**
 * Whether the agent stopped because it could not use the model: the plan does not include it, or the installed
 * version does not know it. From what Claude Code and Codex print.
 */
export const isModelRefused = (error: string): boolean =>
  /selected model|not available with the Claude|restricts model selection|\bmodel\b.{0,60}(?:not supported|not available|does not exist|requires a newer version)/i.test(
    error
  );

/** Where an agent's credit is topped up: the account behind it, not the tool's name. */
const CREDIT_ACCOUNT: Readonly<Record<string, string>> = {
  'claude-code': 'Claude account',
  codex: 'OpenAI account'
};

/** The agent's words, ending in a full stop, without the exit code that is in the details. */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/**
 * The analysis stopped. It leads with the reason in plain words, then the way on that works right now: without AI when
 * the agent cannot run (no credit), again when it may have been a one-off. Trying again can be with another model,
 * and starts on one when the model was the problem. The raw output is one click away.
 */
export function AnalyzeFailedStep({
  state,
  busy,
  onRetry,
  onWithoutAi,
  onWithAgent
}: {
  state: WizardState;
  busy: string | undefined;
  onRetry: (modelId: string) => void;
  onWithoutAi: () => void;
  onWithAgent: (agentId: string) => void;
}) {
  const agent = state.agents?.find((option) => option.id === state.choice?.agentId);
  const usesAi = agent !== undefined && agent.id !== 'none';
  const raw = state.error ?? '';
  const { said, exitCode } = analysisError(raw);
  const outOfCredit = usesAi && /credit|quota|billing|usage limit|rate limit/i.test(raw);
  const models = usesAi ? agent.models : [];
  const usedModel = models.findIndex((model) => model.id === state.choice?.modelId);
  const modelRefused = usesAi && models[usedModel] !== undefined && !outOfCredit && isModelRefused(raw);
  const [modelId, setModelId] = useState(
    modelRefused ? models[(usedModel + 1) % models.length]!.id : (state.choice?.modelId ?? 'default')
  );
  // Only what the agent itself printed is quoted; that it took too long is a fact about it.
  const quoted = usesAi && (exitCode !== undefined || modelRefused);
  const firstLine = said.split('\n')[0]!;
  // The whole output is worth a look only when it says more than the line above it.
  const saysMore = said !== firstLine || exitCode !== undefined;
  const [showDetails, setShowDetails] = useState(false);
  const title = outOfCredit
    ? `${agent.label} may have hit a limit`
    : modelRefused
      ? `${agent.label} couldn't use ${models[usedModel]!.label}`
      : usesAi
        ? `${agent.label} couldn't finish the analysis`
        : "Couldn't finish the analysis";

  // After a failed scan without AI, the agent on this machine is the other way on.
  const otherAgent = usesAi
    ? undefined
    : state.agents?.find((option) => option.id !== 'none' && option.installed !== false);

  const other = usesAi ? (
    <Button
      className="w-big"
      disabled={busy !== undefined}
      isLoading={busy === 'start-plain'}
      key="other"
      onClick={onWithoutAi}
      variant={outOfCredit ? 'primary' : 'secondary'}
    >
      Analyze without AI
    </Button>
  ) : (
    otherAgent !== undefined && (
      <Button
        className="w-big"
        disabled={busy !== undefined}
        isLoading={busy === 'start-agent'}
        key="other"
        onClick={() => onWithAgent(otherAgent.id)}
        variant="secondary"
      >
        Analyze with {otherAgent.label}
      </Button>
    )
  );
  const model = models.length > 1 && (
    <ModelSelect isDisabled={busy !== undefined} key="model" modelId={modelId} models={models} onChoose={setModelId} />
  );
  const retry = (
    <Button
      className="w-big"
      disabled={busy !== undefined}
      isLoading={busy === 'start'}
      key="retry"
      onClick={() => onRetry(modelId)}
      variant={outOfCredit ? 'secondary' : 'primary'}
    >
      {usesAi ? `Try ${agent.label} again` : 'Try again'}
    </Button>
  );
  /** What to do before trying again, when there is something. */
  const first: ReactNode = outOfCredit ? (
    `Check your ${CREDIT_ACCOUNT[agent.id] ?? `${agent.label} account`} balance or limits, then try again.`
  ) : usesAi ? undefined : (
    <>
      Run <span className="wizard-code whitespace-nowrap">{cli('init --headless')}</span> in your terminal to see the
      full output.
    </>
  );

  return (
    <div className="w-enter">
      <header className="w-hero">
        <h1 className="w-title">{title}</h1>
        <p className="w-lede">
          {said === '' ? (
            'It stopped without giving an error.'
          ) : quoted ? (
            <>
              {agent.label} said: &quot;{sentence(firstLine)}&quot;
            </>
          ) : (
            sentence(firstLine)
          )}
        </p>
        <p className="w-lede w-lede-next">Nothing was written to your project or created on AWS.</p>
      </header>

      <div className="w-ways">{outOfCredit ? [other, model, retry] : [model, retry, other]}</div>
      {first !== undefined && <p className="w-ways-note">{first}</p>}

      {raw !== '' && saysMore && (
        <div className="w-terminal">
          <button
            aria-expanded={showDetails}
            className="w-disclosure"
            onClick={() => setShowDetails(!showDetails)}
            type="button"
          >
            <BiChevronRight aria-hidden className="w-disclosure-chevron" size={16} />
            {showDetails ? 'Hide output' : 'Show output'}
          </button>
          {showDetails && (
            <pre className="w-log">
              {raw}
              {exitCode === undefined ? '' : `\n\nExit code ${exitCode}`}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
