/**
 * How many tokens a coding agent has used, read from its output while it runs.
 *
 * Every token counts once: what went to the model for the first time (`input` and, for Claude, what it put in its
 * cache) and what the model wrote. Each turn sends the whole conversation again, and nearly all of that comes from the
 * provider's cache. Counting those re-reads would add the same text once per turn, so they are left out, as in the
 * "tokens used" that Codex itself prints.
 *
 * Claude Code reports usage on every message. One message comes as several lines (one per part), each with the whole
 * usage of that message so far, so a message is counted by its id at its highest. Its output is complete only in the
 * result at the end, which then replaces the sum. Codex reports only when a turn ends.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseLine = (line: string): Record<string, unknown> | undefined => {
  try {
    const event: unknown = JSON.parse(line);
    return isRecord(event) ? event : undefined;
  } catch {
    return undefined;
  }
};

const numberIn = (usage: Record<string, unknown>, key: string): number =>
  typeof usage[key] === 'number' && Number.isFinite(usage[key]) ? usage[key] : 0;

const claudeTokens = (usage: Record<string, unknown>): number =>
  numberIn(usage, 'input_tokens') + numberIn(usage, 'cache_creation_input_tokens') + numberIn(usage, 'output_tokens');

/** Codex counts the cached part inside the input. */
const codexTokens = (usage: Record<string, unknown>): number =>
  Math.max(0, numberIn(usage, 'input_tokens') - numberIn(usage, 'cached_input_tokens')) +
  numberIn(usage, 'output_tokens');

/**
 * Counts one run. Give it each line of the agent's output; it answers the new total when the line raised it, and
 * nothing otherwise, so a run that reports no usage never shows a zero.
 */
export const createTokenCounter = (provider: 'claude-code' | 'codex'): ((line: string) => number | undefined) => {
  const perMessage = new Map<string, number>();
  let finished = 0;
  let total = 0;
  return (line) => {
    const event = parseLine(line);
    if (event === undefined) return undefined;
    if (provider === 'codex') {
      if (event.type === 'turn.completed' && isRecord(event.usage)) finished += codexTokens(event.usage);
    } else if (event.type === 'result' && isRecord(event.usage)) {
      finished = claudeTokens(event.usage);
    } else if (event.type === 'assistant' && isRecord(event.message) && isRecord(event.message.usage)) {
      const { id } = event.message;
      if (typeof id === 'string') {
        perMessage.set(id, Math.max(perMessage.get(id) ?? 0, claudeTokens(event.message.usage)));
      }
    }
    const counted = Math.max(
      finished,
      [...perMessage.values()].reduce((sum, tokens) => sum + tokens, 0)
    );
    if (counted <= total) return undefined;
    total = counted;
    return total;
  };
};
