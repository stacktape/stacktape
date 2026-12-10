/**
 * Every word and sample value of the home page's "Built for coding agents" section.
 *
 * The facts are those of `apps/docs/content/using-with-ai/mcp-server-setup.mdx`, `agent-mode-in-dev.mdx` and
 * `apps/docs/content/cli/mcp-add.mdx`: the six tools and what each is for, the shape of a tool's result and its
 * 30,000-character cap, the dev agent's messages (`REBUILD_FAILED`, `Rebuilt api.`, `Reset mainDb.`), the words of the
 * confirmation form for a destructive command, the seven agents `mcp add` sets up, and that a session of another
 * worktree is never acted on without its ID. The sample is the `acme-shop` project of `acme/shop`.
 */

export const HEADLINE = { before: 'Built for', taped: 'coding agents' };

export const OPENER = {
  frame: "Most cloud MCP servers dump dozens of tools and raw logs into your agent's context.",
  claim: 'Your agent gets six typed tools, offline docs, and safe local testing.'
};

const PROJECT = 'acme-shop';
/** Every tool's name starts with this. */
const PREFIX = 'stacktape_';

/**
 * The lead: the six tools as an agent lists them, and one call with the result it returns. The result has the fields
 * of the server's `stacktape.mcp.tool-result.v1` envelope.
 */
export const TOOLS = {
  title: 'Six tools, zero context bloat',
  line: 'Each call returns compact typed JSON, capped at 30,000 characters, instead of raw terminal output.',
  server: 'stacktape',
  kind: 'MCP server',
  count: '6 tools',
  prefix: PREFIX,
  tools: [
    { name: 'project', does: 'reads your repo and config' },
    { name: 'docs', does: 'searches offline docs' },
    { name: 'cli', does: 'plans and runs commands' },
    { name: 'dev', does: 'runs and tests dev mode' },
    { name: 'incident', does: 'reads incident context' },
    { name: 'sign_in', does: 'signs in via your browser' }
  ],
  /** The tool the call on the right goes to. */
  called: 'dev',
  call: 'rebuild api',
  result: [
    { key: 'ok', value: 'true' },
    { key: 'code', value: '"OK"' },
    { key: 'message', value: '"Rebuilt api."' },
    { key: 'data', value: '{ … }' }
  ],
  cap: '30,000 characters at most'
} as const;

/** One run of an agent in dev mode, step by step: what the agent does itself, and each call it makes with its result. */
export const LOOP = {
  title: 'Agents test their own changes',
  line: 'Your agent starts dev mode, rebuilds what it changed and tests it against local databases.',
  who: 'Coding agent',
  tool: `${PREFIX}dev`,
  steps: [
    { by: 'agent', text: 'Edits', code: 'api/src/orders.ts' },
    { by: 'tool', action: 'rebuild', target: 'api', result: 'REBUILD_FAILED', failed: true },
    { by: 'agent', text: 'Fixes the error' },
    { by: 'tool', action: 'rebuild', target: 'api', result: 'Rebuilt api.' },
    { by: 'tool', action: 'reset_db', target: 'mainDb', result: 'Reset mainDb.' },
    { by: 'agent', text: 'Runs its test' },
    { by: 'tool', action: 'query', target: 'mainDb', result: '1 row in orders' }
  ]
} as const;

/**
 * A delete an agent asked for, and the form the person's own client shows for it, with the server's words. Only
 * deletes wait for a person: a deploy or a rollback runs on the agent's own `confirm: true`, so the picture shows
 * neither.
 */
export const GATES = {
  title: 'Deletes need a human',
  line: 'Secrets come back as `<<OMITTED>>`. Deleting a stack or secret waits for you to confirm.',
  tool: `${PREFIX}cli`,
  command: 'delete',
  waits: 'Waits for you',
  form: {
    message: 'Confirm high-risk Stacktape command: delete',
    target: `projectName=${PROJECT}, stage=production`,
    field: 'Execute destructive command',
    decline: 'Decline',
    accept: 'Accept'
  }
} as const;

/**
 * A `stacktape_docs` call for one property of the config, and the definition it returns from the index bundled with
 * the CLI (`packages/config/src/relational-databases.ts`, `DatabaseAccessibility.accessibilityMode`).
 */
export const DOCS = {
  title: 'Offline docs pinned to CLI',
  line: 'Your agent searches offline docs and the exact config schema instead of guessing old syntax.',
  tool: `${PREFIX}docs`,
  call: { action: 'get', resourceType: 'relational-database', propertyName: 'accessibilityMode' },
  result: {
    comment: 'Who can connect to this database',
    values: ['internet', 'vpc', 'scoping-workloads-in-vpc', 'whitelisted-ips-only']
  },
  version: 'Same version as your CLI',
  fact: '0 network calls'
} as const;

/**
 * `stacktape mcp add` on a machine with four of the seven supported agents installed. The four are the ones the hero
 * has marks for (`../../heroes/label/agent-marks.ts`); `mark` is the name of the mark there.
 */
export const ADD = {
  title: 'One command wires seven agents',
  line: '`stacktape mcp add` finds the coding agents on your machine, connects each one and checks the connection.',
  command: 'stacktape mcp add',
  connected: 'Connected',
  agents: [
    { name: 'Claude Code', mark: 'Claude Code' },
    { name: 'Codex', mark: 'Codex' },
    { name: 'Cursor', mark: 'Cursor' },
    { name: 'Copilot CLI', mark: 'GitHub Copilot' }
  ],
  also: 'Also VS Code, Windsurf and OpenCode'
} as const;

/**
 * Two worktrees of the repository, each with an agent and its own dev session. A call that would change the other
 * worktree's session is refused (`DEV_SESSION_ID_REQUIRED`) unless it names that session's ID.
 */
export const WORKTREES = {
  title: 'Safe across parallel worktrees',
  line: 'Each dev session belongs to its worktree. An agent in another worktree cannot reset or rebuild it by accident.',
  sessions: [
    { branch: 'feat/billing', port: ':7331', calls: ['rebuild api', 'reset_db mainDb'] },
    { branch: 'feat/search', port: ':7332', calls: ['rebuild web', 'query mainDb'] }
  ],
  refused: { call: 'reset_db', says: 'Refused across worktrees' }
} as const;
