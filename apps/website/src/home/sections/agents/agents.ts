/**
 * Every word and sample value of the home page's "Built for coding agents" section.
 *
 * The facts are those of `apps/docs/content/using-with-ai/mcp-server-setup.mdx` and `agent-mode-in-dev.mdx`: the six
 * tools and what each is for, the 30,000-character cap on a response, the result envelope (`ok`, `code`, `message`,
 * `data`), the dev agent's messages (`REBUILD_FAILED`, `Rebuilt api.`, `Reset mainDb.`), the safety levels and the
 * words of the confirmation form for a destructive command. The sample is the `acme-shop` project of `acme/shop`.
 */

export const HEADLINE = { before: 'Built for', taped: 'coding agents' };

export const OPENER = {
  frame: "Most cloud MCP servers dump dozens of tools and raw logs into your agent's context.",
  claim: 'Stacktape exposes six typed tools with offline docs and safe local testing.'
};

const PROJECT = 'acme-shop';

/** The one command that connects the coding agents on a machine, with Copy. */
export const SETUP = { label: 'Run once', command: 'stacktape mcp add' };

/**
 * The lead: what an agent loads and what a call returns. The other server is drawn without names or numbers, because
 * no comparison has been measured.
 */
export const TOOLS = {
  title: 'Six tools, zero context bloat',
  line: 'Each call returns compact typed JSON, capped at 30,000 characters, instead of raw terminal output.',
  other: { name: 'A typical cloud MCP server', tools: 'Dozens of tools', result: 'Raw terminal output' },
  ours: { name: 'Stacktape MCP server', tools: 'Six tools', result: 'Typed JSON' },
  label: "In your agent's context",
  /** Every tool's name starts with this. */
  prefix: 'stacktape_',
  tools: [
    { name: 'project', does: 'reads your repo and config' },
    { name: 'docs', does: 'searches the bundled docs' },
    { name: 'cli', does: 'plans and runs commands' },
    { name: 'dev', does: 'runs and tests dev mode' },
    { name: 'incident', does: "fetches an incident's context" },
    { name: 'sign_in', does: 'signs in through your browser' }
  ],
  result: [
    { key: 'ok', value: 'true' },
    { key: 'code', value: '"OK"' },
    { key: 'message', value: '"Rebuilt api."' },
    { key: 'data', value: '{ … }' }
  ],
  cap: '30,000 characters at most'
} as const;

/**
 * One run of an agent in dev mode, step by step. `ready` is what `status` reports during the step: false from the
 * moment a rebuild starts until one succeeds, so the agent tests only code that is built and running.
 */
export const LOOP = {
  title: 'Agents test their own changes',
  line: 'Your agent starts dev mode, rebuilds what it changed and tests it against local databases.',
  caption: 'One agent run with',
  tool: 'stacktape_dev',
  notReady: 'ready: false',
  ready: 'ready: true',
  steps: [
    { by: 'agent', text: 'Edits', code: 'api/src/orders.ts', ready: true },
    { by: 'tool', action: 'rebuild', target: 'api', result: 'REBUILD_FAILED', failed: true, ready: false },
    { by: 'agent', text: 'Fixes the error', ready: false },
    { by: 'tool', action: 'rebuild', target: 'api', result: 'Rebuilt api.', ready: false },
    { by: 'tool', action: 'reset_db', target: 'mainDb', result: 'Reset mainDb.', note: 'in milliseconds', ready: true },
    { by: 'agent', text: 'Runs its test', ready: true },
    { by: 'tool', action: 'query', target: 'mainDb', result: '1 row in orders', ready: true }
  ]
} as const;

/**
 * What `stacktape_cli` does with a command, by what the command can do. Only deletes wait for a person: a deploy or a
 * rollback runs on the agent's own `confirm: true`.
 */
export const GATES = {
  title: 'Deletes need a human',
  line: 'Secrets come back as `<<OMITTED>>`. Deleting a stack or a secret waits for your own confirmation.',
  tiers: [
    {
      level: 'Reads',
      commands: ['logs', 'status', 'query sql'],
      gate: 'open',
      outcome: 'Run',
      detail: 'Queries accept only read statements.'
    },
    {
      level: 'Changes',
      commands: ['deploy', 'rollback'],
      gate: 'flag',
      flag: 'confirm: true',
      outcome: 'Run',
      detail: 'The agent plans the command, then confirms it.'
    },
    {
      level: 'Deletes',
      commands: ['delete', 'secret delete'],
      gate: 'human',
      outcome: 'Wait for you',
      detail: "The agent's own confirm is not enough."
    }
  ],
  form: {
    label: 'Confirmation form',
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
  line: 'Your agent searches bundled docs and the exact config schema offline, instead of guessing stale syntax.',
  tool: 'stacktape_docs',
  call: [
    { key: 'action', value: 'get' },
    { key: 'resourceType', value: 'relational-database' },
    { key: 'propertyName', value: 'accessibilityMode' }
  ],
  result: {
    comment: 'Who can connect to this database',
    property: 'accessibilityMode',
    values: ['internet', 'vpc', 'scoping-workloads-in-vpc', 'whitelisted-ips-only']
  },
  facts: ['0 network calls', 'Same version as your CLI']
} as const;
