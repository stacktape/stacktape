import { Button } from '@stacktape/ui-react/button';
import { useState } from 'react';
import { BiChevronRight } from 'react-icons/bi';
import { cli } from '../deploy-commands';
import type { WizardState } from '../session';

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

/** Where an agent's credit is topped up: the account behind it, not the tool's name. */
const CREDIT_ACCOUNT: Readonly<Record<string, string>> = {
  'claude-code': 'Claude account',
  codex: 'OpenAI account'
};

/** The agent's words, ending in a full stop, without the exit code that is in the details. */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/**
 * The analysis stopped. It leads with the reason in plain words, then the way on that works right now: without AI when
 * the agent cannot run (no credit), again when it may have been a one-off. The raw output is one click away.
 */
export function AnalyzeFailedStep({
  state,
  busy,
  onRetry,
  onWithoutAi
}: {
  state: WizardState;
  busy: string | undefined;
  onRetry: () => void;
  onWithoutAi: () => void;
}) {
  const agent = state.agents?.find((option) => option.id === state.choice?.agentId);
  const usesAi = agent !== undefined && agent.id !== 'none';
  const raw = state.error ?? '';
  const { said, exitCode } = analysisError(raw);
  const outOfCredit = usesAi && /credit|quota|billing|usage limit|rate limit/i.test(raw);
  // Only what the agent itself printed is quoted; that it took too long is a fact about it.
  const quoted = usesAi && exitCode !== undefined;
  const firstLine = said.split('\n')[0]!;
  // The whole output is worth a look only when it says more than the line above it.
  const saysMore = said !== firstLine || exitCode !== undefined;
  const [showDetails, setShowDetails] = useState(false);
  const title = outOfCredit
    ? `${agent.label} ran out of credit`
    : usesAi
      ? `${agent.label} stopped before it finished`
      : 'The analysis stopped';

  const withoutAi = (
    <div className="w-way">
      <Button
        className="w-big"
        disabled={busy !== undefined}
        isLoading={busy === 'start-plain'}
        onClick={onWithoutAi}
        variant={outOfCredit ? 'primary' : 'secondary'}
      >
        Analyze without AI
      </Button>
      <p>Reads manifests and config files to draft your setup.</p>
    </div>
  );
  const retry = (
    <div className="w-way">
      <Button
        className="w-big"
        disabled={busy !== undefined}
        isLoading={busy === 'start'}
        onClick={onRetry}
        variant={outOfCredit ? 'secondary' : 'primary'}
      >
        {usesAi ? `Try ${agent.label} again` : 'Try again'}
      </Button>
      <p>
        {outOfCredit
          ? `Add credit to your ${CREDIT_ACCOUNT[agent.id] ?? `${agent.label} account`} first.`
          : usesAi
            ? 'It may have been a one-off.'
            : `If it keeps stopping, run ${cli('init --headless')} in a terminal to see the full output.`}
      </p>
    </div>
  );

  return (
    <div className="w-enter">
      <header className="w-hero">
        <h1 className="w-title">{title}</h1>
        <p className="w-lede">
          {said === '' ? (
            'It stopped before it reported anything.'
          ) : quoted ? (
            <>
              {agent.label} said: “{sentence(firstLine)}”
            </>
          ) : (
            sentence(firstLine)
          )}
        </p>
        <p className="w-lede w-lede-next">Nothing was written and nothing was created on AWS.</p>
      </header>

      <div className="w-card w-ways">
        {outOfCredit || !usesAi ? (
          <>
            {usesAi && withoutAi}
            {retry}
          </>
        ) : (
          <>
            {retry}
            {withoutAi}
          </>
        )}
      </div>

      {raw !== '' && saysMore && (
        <div className="w-terminal">
          <button
            aria-expanded={showDetails}
            className="w-disclosure"
            onClick={() => setShowDetails(!showDetails)}
            type="button"
          >
            <BiChevronRight aria-hidden className="w-disclosure-chevron" size={16} />
            {showDetails ? 'Hide what it printed' : 'Show what it printed'}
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
