/**
 * Every word and sample value of the home page's security section, "Harder to hack without a security team".
 *
 * The sample is the production stage of acme-shop. The texts a product prints are the product's own:
 *
 * - the blocked deploy is the CLI's guardrail error (`apps/cli/src/domain/config-manager/utils/validation.ts`),
 * - finding titles and guardrail names are the rule catalog's (`packages/console-api/src/security.ts`, `guardrails.ts`),
 * - the alert's sentence is the Console's notification, and a bucket's reach is worded as on the Console's Exposure
 *   page,
 * - the key form's fields and choices are the Console's "New organization key" dialog.
 */

export const HEADLINE = { taped: 'Harder to hack', plain: 'without a security team' };

export const OPENER = {
  frame: "Breaches happen every week, and small teams don't have anyone doing security work.",
  claim: 'Stacktape scans your stacks and packages on every deploy, then re-scans packages nightly.'
};

const PROJECT = 'acme-shop';
const STAGE = 'production';
const STACK = `${PROJECT}-${STAGE}`;
const GUARDRAIL = 'Keep SQL and OpenSearch private';
/** How many guardrails the catalog has (`GUARDRAIL_TITLES`). */
const GUARDRAIL_COUNT = 18;
/** Three of them, by the catalog's names, the one the deploy breaks first. */
const SHOWN_GUARDRAILS = [GUARDRAIL, 'Region restriction', 'Protect databases from deletion'];

/**
 * The lead: a deploy that breaks a guardrail of the organization, stopped by the CLI before it changes anything.
 * Beside it are three of the rules that are switched on.
 */
export const GUARDRAILS = {
  title: 'Guardrails block unsafe deploys',
  line: `${GUARDRAIL_COUNT} opt-in guardrails stop public databases or unapproved regions before anything changes in AWS.`,
  guardrail: GUARDRAIL,
  rules: {
    label: 'Guardrails',
    scope: 'Whole organization',
    names: SHOWN_GUARDRAILS,
    more: `${GUARDRAIL_COUNT - SHOWN_GUARDRAILS.length} more guardrails`
  },
  terminal: {
    command: 'stacktape deploy',
    flags: `--stage ${STAGE}`,
    error: 'GUARDRAIL Error',
    before: 'Blocked by the organization guardrail',
    /** What the CLI names is between backticks. */
    message: 'Database `mainDb` uses accessibility mode `internet`.',
    state: 'Nothing changed in AWS'
  }
} as const;

/**
 * Four days of one deploy as a calendar. Nothing is deployed after Monday: the package list saved then is checked
 * again each night, and the check after a new advisory finds it. A check falls on the night before its day; `at` is
 * how far into its day the advisory is published.
 */
export const TIMELINE = {
  title: 'Catch vulnerabilities without redeploying',
  line: "Stacktape saves each deploy's package list and scans it against OSV.dev every night.",
  days: ['Mon', 'Tue', 'Wed', 'Thu'],
  deploy: { label: 'Deploy', resource: 'api' },
  checkLabel: 'Nightly scan',
  checks: [
    { day: 1, found: false, says: 'clean' },
    { day: 2, found: false, says: 'clean' },
    { day: 3, found: true, says: 'found' }
  ],
  advisory: { day: 2, at: 0.3, label: 'New advisory', does: 'published' },
  alert: { sender: 'Stacktape', count: 'New vulnerability: 1 critical', where: `${PROJECT} / ${STAGE}` }
} as const;

/**
 * Two findings as the Console lists them. The first is a secret set in plain text, with the edit that fixes it: its
 * value is covered because it never leaves the repository. The second is a bucket anyone on the internet can read.
 */
export const FINDINGS = {
  title: 'Flag plain-text secrets and exposure',
  line: 'Every deploy runs 11 checks, flags plain-text secrets and lists what the internet can reach.',
  secret: {
    severity: 'Critical',
    title: 'Secret stored as a plain environment variable',
    where: 'api',
    variable: 'STRIPE_KEY',
    /** How the value starts. The rest is covered. */
    prefix: 'sk_live_',
    fix: "$Secret('stripe-key')"
  },
  exposed: {
    severity: 'Medium',
    title: 'Bucket readable or writable by anyone',
    where: 'uploads',
    reach: 'Anyone can read'
  }
} as const;

/**
 * Who can do what, as a chain from a team member to the AWS account: a Developer reaches the projects chosen for
 * them, the Console keeps a record, and it acts in the account through one IAM role.
 */
export const TRUST = {
  title: 'Revoke AWS access any time',
  line: "Delete one CloudFormation stack to remove Stacktape's IAM role while your stacks keep running.",
  member: { name: 'Alice', role: 'Developer', fact: 'Chosen projects only' },
  console: { name: 'Stacktape Console', fact: '400-day audit log' },
  step: 'assumes',
  account: {
    label: 'Your AWS account',
    role: { name: 'IAM role', note: 'Created by a stack you can read and delete' },
    kept: { name: 'Secrets Manager', fact: 'Secrets stay here' }
  }
} as const;

/**
 * A delete of the production stack tried in the AWS console, and refused by AWS itself. Two locks hold it: the
 * stack's termination protection (`deploymentConfig.terminationProtection`) and the database's deletion protection
 * (`deletionProtection`, which `stacktape init` sets for production stages). Both are settings in the config, not
 * defaults.
 */
export const LOCKS = {
  title: 'Lock production against deletion',
  line: 'Enable locks in config so AWS refuses deletes from coding agents and the AWS console.',
  where: 'AWS console',
  ask: { before: 'Delete', stack: STACK, after: '?' },
  actions: { cancel: 'Cancel', confirm: 'Delete stack' },
  refused: 'Refused by AWS',
  locks: [
    { what: STACK, kind: 'Stack', lock: 'Termination protection' },
    { what: 'mainDb', kind: 'Database', lock: 'Deletion protection' }
  ]
} as const;

/**
 * The Console's form for a new organization key, filled in for a deploy pipeline: a Developer key limited to one
 * project and one AWS account, which ends after one of the form's four periods.
 */
export const KEYS = {
  title: 'Scoped API keys that expire',
  line: 'Limit API keys to chosen projects and AWS accounts, and revoke one if it leaks.',
  form: 'New organization key',
  fields: [
    { label: 'Name', value: 'github-actions', kind: 'text' },
    { label: 'Role', value: 'Developer', kind: 'choice' },
    { label: 'Projects', value: PROJECT, kind: 'limit' },
    { label: 'AWS accounts', value: STAGE, kind: 'limit' },
    { label: 'Expires in', value: '90 days', kind: 'expiry' }
  ],
  button: 'Create key'
} as const;
