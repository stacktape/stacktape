/**
 * Every word and sample value of the home page's security section, "Security without a security team".
 *
 * The sample is the production stage of acme-shop. The texts a product prints are the product's own:
 *
 * - the blocked deploy is the CLI's guardrail error (`apps/cli/src/domain/config-manager/utils/validation.ts`),
 * - finding titles and guardrail names are the rule catalog's (`packages/console-api/src/security.ts`, `guardrails.ts`),
 * - the alert's sentence is the Console's notification, and the reach of each resource is worded as on the Console's
 *   Exposure page.
 */

export const HEADLINE = { plain: 'Security without a', taped: 'security team' };

export const OPENER = {
  frame: 'Most breaches start small: a public database, a leaked key, an outdated package.',
  claim: 'Stacktape checks your cloud and your code on every deploy.'
};

const PROJECT = 'acme-shop';
const STAGE = 'production';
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
  line: `${GUARDRAIL_COUNT} organization-wide rules stop a public database or an unapproved region before anything changes in AWS.`,
  guardrail: GUARDRAIL,
  rules: {
    label: 'On for the whole organization',
    names: SHOWN_GUARDRAILS,
    more: `${GUARDRAIL_COUNT - SHOWN_GUARDRAILS.length} more rules`
  },
  terminal: {
    command: `stacktape deploy --stage ${STAGE}`,
    error: 'Guardrail Error',
    before: 'Blocked by the organization guardrail',
    /** The message, a sentence to a line, with what the CLI sets in backticks marked by them. */
    message: [
      'Database `mainDb` uses accessibility mode `internet`.',
      'It must use `vpc` or `scoping-workloads-in-vpc`.'
    ],
    state: 'Nothing changed in AWS'
  }
} as const;

/**
 * Four days of one deploy as a week in a calendar. Nothing is deployed after Monday: the package list saved then is
 * checked again each night, and the check after a new advisory finds it. `at` is the part of the day an entry falls
 * in, which only orders the entries of one day.
 */
export const TIMELINE = {
  title: 'New CVEs in old deploys',
  line: 'Each deploy saves a list of its packages. Stacktape checks it against OSV.dev again every night.',
  days: ['Mon', 'Tue', 'Wed', 'Thu'],
  deploy: { day: 0, at: 0.3, label: 'Deploy', resource: 'api', fact: 'Package list saved in your S3' },
  /** A check falls on the night before each day. */
  checks: [
    { day: 1, found: false },
    { day: 2, found: false },
    { day: 3, found: true }
  ],
  checkLabel: 'Nightly check',
  clean: 'clean',
  found: 'found',
  advisory: { day: 2, at: 0.55, label: 'New CVE published', source: 'OSV.dev' },
  running: 'Same deploy, still running',
  alert: {
    label: 'Alert',
    sender: 'Stacktape',
    text: `1 critical new vulnerability in ${PROJECT}/${STAGE}`,
    workload: 'api',
    severity: 'Critical',
    fix: 'Fixed in 3.0.14'
  }
} as const;

/**
 * A critical finding as the Console shows it, and what the internet can reach in the stage. The secret's value is
 * covered because it never leaves the repository: the report carries the variable's name and where it is set.
 */
export const FINDINGS = {
  title: 'Catch leaked secrets and exposure',
  line: 'Every deploy runs 11 checks, flags plain-text secrets and lists what the internet can reach.',
  secret: {
    severity: 'Critical',
    title: 'Secret stored as a plain environment variable',
    where: 'api',
    variable: 'STRIPE_KEY',
    /** How the value starts. The rest is under the label: the value is never part of a report. */
    prefix: 'sk_live_',
    fix: "$Secret('stripe-key')",
    fact: 'Value never uploaded'
  },
  exposure: {
    label: 'Exposure',
    stage: `${PROJECT} / ${STAGE}`,
    rows: [
      { name: 'api', type: 'web-service', reach: 'Anyone on the internet', note: 'Firewall on', flagged: false },
      { name: 'mainDb', type: 'relational-database', reach: 'Only your own workloads', note: null, flagged: false },
      { name: 'uploads', type: 'bucket', reach: 'Anyone can read', note: 'Flagged', flagged: true }
    ]
  }
} as const;

/**
 * Who can do what: a Developer reaches the projects and AWS accounts chosen for them, the Console acts in an account
 * through one IAM role, and both sides keep a record.
 */
export const TRUST = {
  title: 'Inspectable AWS role, scoped team',
  line: 'Delete one CloudFormation stack to revoke the role. Two-factor sign-in can be required; SSO is on Flexible.',
  member: { name: 'Alice', role: 'Developer', fact: 'Chosen projects only' },
  console: { name: 'Stacktape Console', fact: 'Audit log, 400 days' },
  step: 'assumes',
  account: {
    label: 'Your AWS account',
    cap: 'Cap it with your AWS SCPs',
    role: { name: 'IAM role', note: 'One role, created by a stack you can read' },
    parts: [
      { name: 'Secrets Manager', fact: 'Secrets stay here' },
      { name: 'CloudTrail', fact: '90 days of events' }
    ]
  }
} as const;
