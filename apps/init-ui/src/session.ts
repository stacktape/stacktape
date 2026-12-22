/**
 * Talking to the CLI that opened this page.
 *
 * The page arrives with a one-time token in its fragment, spends it immediately, and from then on
 * holds a cookie plus a CSRF token. Reading the fragment and then clearing it matters: a URL sitting
 * in the address bar is one screenshot or one shared link away from being someone else's, and the
 * token is single-use anyway, so leaving it visible only invites confusion when it stops working.
 */

import { allowCrashReports } from './crash-report';
import { cli, setCliCommand } from './deploy-commands';
import type { DeployResource } from './deploy-model';
import { keepPriceWhileRepricing } from './reprice';
import type {
  DeploymentPreferenceChange,
  DeploymentPreferences
} from '@stacktape/config-inference/compose/preferences';
import type { SettingChange } from '@stacktape/config-inference/compose/resource-settings';

/** A decision taken on the user's behalf, with what else it could have been. */
export type WizardDecision = {
  id: string;
  kind: string;
  /** The value that was used. */
  chosen: string;
  /** Everything else it could be, so the control never invents an option. */
  alternatives: string[];
  parameters: Record<string, unknown>;
  evidence: Array<{ file: string; line: number; quote: string; field?: string }>;
  /** Worth a glance: getting this one wrong is discovered in production. */
  notable: boolean;
};

type WizardService = {
  name: string;
  path: string;
  language: string;
  framework?: string;
  exposesHttp: boolean;
  port?: number;
  executionModel: 'long-running' | 'per-request' | 'scheduled';
  servesStaticAssets?: { path: string };
  functionTriggers?: Array<{ type: string }>;
  source: 'probe' | 'agent';
  evidence: Array<{ file: string; line: number; quote: string }>;
};

type WizardDependency = {
  name: string;
  kind: string;
  consumedBy: string[];
  currentlyHostedOn?: string;
  source: 'probe' | 'agent';
  evidence: Array<{ file: string; line: number; quote: string }>;
};

type WizardExistingDeployment = {
  tool: string;
  managesAws: boolean;
};

type WizardModelOption = { id: string; label: string; description: string };

/** An AWS profile on this machine, as `~/.aws` declares it: its name, how it signs in, and its region. */
export type WizardAwsProfile = { name: string; kind: 'sso' | 'login' | 'keys' | 'role' | 'other'; region?: string };

export type WizardAgentOption = {
  id: string;
  label: string;
  version?: string;
  description: string;
  models: WizardModelOption[];
  recommended?: boolean;
  /** Recommended because it is the agent used most on this machine, out of several. */
  mostUsed?: true;
  /** One Stacktape can drive that is not on this machine: shown so people know it exists, never started. */
  installed?: false;
};

/** What went wrong at the current sign-in step. `code` selects the way out the panel offers, or the field it is about. */
export type WizardSignInError = { code: string; message: string };

/** Where the sign-in window goes: straight to a provider, or to the Console's sign-in page with every method. */
export type SignInProvider = 'google' | 'github' | 'console';

/**
 * Where signing in to Stacktape from this page has got to, one step at a time.
 *
 * Held by the CLI, so a reload lands on the same step. It never contains a token or the API key:
 * those stay in the CLI's memory. The user code is meant to be shown; it cannot sign anyone in.
 */
export type WizardSignIn =
  | { step: 'signed-out'; error?: WizardSignInError }
  /** Waiting for the sign-in window, which comes back to the CLI on its own. */
  | {
      step: 'window';
      provider: SignInProvider;
      address: string;
      /** Milliseconds since the epoch. */
      expiresAt: number;
    }
  /**
   * Waiting for approval of a code on the Console's page: this page is not open on the CLI's own address, or the
   * Console does not know the window yet. The addresses are here so the page can be opened again.
   */
  | {
      step: 'waiting';
      userCode: string;
      verificationUri: string;
      verificationUriComplete: string;
      /** Milliseconds since the epoch. */
      expiresAt: number;
    }
  /** Waiting for the code emailed to an address that is not confirmed yet. `codesSent` counts them, from 1. */
  | { step: 'confirm-code'; email: string; codesSent: number; error?: WizardSignInError }
  | { step: 'needs-organization'; organizations: Array<{ id: string; name: string }>; error?: WizardSignInError }
  /** Signed in; the CLI is saving the API key and checking the account. */
  | { step: 'finishing' };

/**
 * One step of signing in, as sent to the CLI. The route names the step; the rest is its body. A password or a code goes
 * to the CLI on this machine, which sends it to Stacktape and to nothing else.
 */
export type SignInRequest =
  | { route: 'cancel' | 'resend' }
  | { route: 'start'; provider: SignInProvider }
  | { route: 'sign-up' | 'sign-in'; email: string; password: string }
  | { route: 'code'; code: string }
  | { route: 'organization'; organizationId: string };

/** The screens that show the sign-up box. */
export type AccountBoxScreen = 'deploy' | 'deploy_failed';

export type AwsSignInAction = 'start' | 'cancel' | 'browser' | { code: string };

export type AwsSsoRequest =
  | { action: 'start'; startUrl: string; region: string }
  | { action: 'cancel' }
  | { action: 'account'; accountId: string }
  | { action: 'save'; accountId: string; roleName: string };

/** The AWS identity a written pipeline deploys as, and how far creating it has got. */
export type PipelineAccess = {
  kind: 'role' | 'user';
  /** The role's or the user's name. */
  name: string;
  accountId: string;
  /** What to store as `AWS_DEPLOY_ROLE_ARN`, for a role. */
  roleArn?: string;
  /** `manual`: this session cannot create it, so the page names what to create in the IAM console. */
  status: 'offered' | 'working' | 'done' | 'failed' | 'manual';
  detail?: string;
  /** The access key made for the user, by its id. Its secret was shown once and is not kept. */
  accessKeyId?: string;
  /** The user has an access key already, made earlier: another one can be made. */
  keyExists?: true;
};

/** A new access key, shown once. */
export type AccessKey = { accessKeyId: string; secretAccessKey: string };

export type WizardState = {
  /** Server-assigned, increasing on every update. See `publish` below for what it is for. */
  revision?: number;
  phase: 'ready' | 'analysing' | 'reviewing' | 'failed';
  projectName: string;
  /** The directory the scan will read. Shown before anything runs. */
  repositoryPath?: string;
  /** A configuration already in the repository. It is never modified; the new one lands beside it. */
  existingConfig?: string;
  /** The `--aws-account` the CLI was started with. Every copyable stack command names it. */
  awsAccount?: string;
  /** The Console the CLI talks to, without a trailing slash. Production when absent. */
  consoleUrl?: string;
  /** How a Stacktape command is typed on this machine (`npx stacktape`). `stacktape` when absent. */
  cliCommand?: string;
  /** The project has a `package.json`, which saving a TypeScript configuration changes too. */
  hasPackageJson?: boolean;
  /** How the project can be read. Chosen on the first screen. */
  agents?: WizardAgentOption[];
  choice?: { agentId: string; modelId: string };
  /** When the latest analysis began (ISO time). A page that reloads during it counts from there. */
  analysisStartedAt?: string;
  /** What the scan found by itself, while the agent still works on the rest. */
  draft?: {
    services: WizardService[];
    resources: Record<string, { type: string; properties: Record<string, unknown> }>;
    /** What those cost. It follows a moment later, and not at all without an estimate. */
    price?: PriceEstimate;
  };
  /** What the scan read before any agent ran: how many files, and the first of them by name. Set once it is done. */
  scan?: { fileCount: number; files: string[] };
  /** The tokens the agent has used in this analysis. Absent when it did not run, or does not say. */
  analysisTokens?: number;
  /** How much infrastructure this configuration is sized for. */
  mode?: 'low-cost' | 'standard' | 'production';
  preferences?: DeploymentPreferences;
  recommendedPreferences?: DeploymentPreferences;
  /** The database engine versions RDS offers, newest first, by engine: what a version setting lists. */
  engineVersions?: Record<string, string[]>;
  /** Set once the configuration is on disk. `existingPath` means this is a file written beside one. */
  configFile?: {
    path: string;
    filename: string;
    format: 'yaml' | 'typescript';
    existingPath?: string;
    region?: string;
  };
  /** The region the file declares: the written file's, otherwise the one writing it would declare. */
  region?: string;
  /** Who this machine is to AWS. Absent until the check has answered. */
  awsIdentity?:
    | {
        available: true;
        accountId: string;
        /** The IAM principal; absent for a connected account, which the deploy reaches through Stacktape. */
        arn?: string;
        region?: string;
        profile?: string;
        accountAlias?: string;
        /** Set: the deploy goes to this account connected to Stacktape, without AWS credentials of this machine. */
        connectedAccount?: string;
      }
    | {
        available: false;
        /** `choose-account`: several connected accounts, none picked yet. */
        reason: 'no-credentials' | 'rejected' | 'choose-account';
        detail: string;
        profile?: string;
      };
  /** The AWS accounts connected to the Stacktape organization that the deploy can go to, and the one picked here. */
  awsConnectedAccounts?: { available: Array<{ name: string; accountId: string }>; selected?: string };
  /**
   * The AWS profiles on this machine (names and how they sign in, never keys) and the one picked on this page. Absent
   * `selected`: the profile the CLI picks by itself, which `awsIdentity.profile` names.
   */
  awsProfiles?: { available: WizardAwsProfile[]; selected?: string };
  /** Whether Docker answers on this machine, which a release command on an SSR site needs. Absent until checked. */
  docker?: { available: boolean };
  /**
   * Whether this machine is signed in to Stacktape. Deploying works either way: signed out, the deploy runs on this
   * machine's AWS credentials alone. Absent while checking. `email` and `organization` are present when the account
   * check could name them. `deploysThroughConsole` is `false` while the AWS account is not connected to that
   * organization: the deploy then runs as it does signed out, and the Console does not record it. `connectsOnDeploy`:
   * the Deploy button connects that AWS account first, unless the page asks it not to.
   */
  stacktapeAccount?: {
    signedIn: boolean;
    detail: string;
    email?: string;
    organization?: string;
    deploysThroughConsole?: boolean;
    connectsOnDeploy?: boolean;
  };
  /** The sign-in step to render while signed out. Absent when this CLI cannot sign in from the page. */
  signIn?: WizardSignIn;
  /**
   * The Console after a successful deploy. `linked`: the deploy ran signed in, so the stage is already there. Any other
   * status belongs to a deploy that ran without a Console connection, and says how far connecting it has got.
   */
  consoleConnection?:
    | { status: 'linked' | 'offered' | 'signing-in' | 'connecting' | 'connected' }
    | { status: 'failed'; detail: string };
  /**
   * Connecting the coding agent picked on the Start step to Stacktape, offered once a deploy has succeeded. It changes
   * that agent's user-level configuration, outside the repository, so it happens only on a click.
   */
  codingAgentSetup?: {
    agentId: string;
    label: string;
    status: 'offered' | 'running' | 'connected' | 'failed';
    /** The same change from a terminal. */
    command: string;
    detail?: string;
  };
  /** The git host this project pushes to, when it is one we generate a pipeline for. */
  gitHost?: 'github' | 'gitlab' | 'bitbucket';
  /** Its `owner/name` there. */
  gitRepository?: string;
  /** The deployment pipeline, once one has been written. */
  pipeline?: {
    filename: string;
    host: string;
    authSummary: string;
    requiredSecrets: Array<{ name: string; description: string }>;
    existingPath?: string;
    /** The AWS identity the pipeline deploys as, in the account the page deploys to. Absent until that is known. */
    access?: PipelineAccess;
  };
  /** The deploy, once one has been asked for. `events` is the CLI's own JSONL stream. */
  deployment?: {
    /** `repairing` means the deploy failed and the agent is working out what we got wrong. */
    status: 'running' | 'repairing' | 'succeeded' | 'failed';
    stage: string;
    region: string;
    commandLine: string;
    /** When this attempt began; the event list is capped, so its first entry cannot say. */
    startedAt?: string;
    events: unknown[];
    /**
     * Every AWS resource this attempt's CloudFormation progress named, with its state and times. Kept whole however
     * long the deploy runs, unlike `events`.
     */
    resources?: DeployResource[];
    lines: string[];
    outcome?: { ok: boolean; code: string; message: string };
    /**
     * One entry per failed attempt the agent was asked about. `applied` means it changed the file;
     * `changedResources` names where, computed by diffing — never taken from the agent's words.
     * `needsApproval` means it changed the file and the user has to start the next deploy.
     */
    repairs?: Array<{
      attempt: number;
      applied: boolean;
      needsApproval?: true;
      changedResources?: string[];
      /** The lines of the file it changed: the new file's line, what stood there, and what does now. */
      changes?: Array<{ line: number; removed: string[]; added: string[] }>;
      /** The estimate before and after, when the repair changed the price. */
      price?: { before: PriceEstimate; after: PriceEstimate };
    }>;
    /** A failed attempt left its progress standing (a retry over an existing stack). It still bills. */
    keptPartialProgress?: boolean;
    /**
     * What AWS is doing with a failed attempt it undoes (deleting a first deploy, putting an update back), looked at
     * after the deploy ended. `failed`: AWS could not undo it. Absent when it is not undone, or nothing could look.
     */
    rollback?: 'running' | 'done' | 'failed';
    /** While `repairing`: the agent reads the code, or its fix waits for AWS to clear the failed attempt. */
    repairStep?: 'reading' | 'waiting';
    /** Typed deployed-resource URLs, by resource; never inferred from build or application logs. */
    urls?: Array<{ resourceName: string; url: string }>;
    /** Connecting the AWS account to the person's organization, the deploy's first step. `failed`: it went on without. */
    connection?: { status: 'running' | 'connected' | 'failed'; accountId: string; startedAt: string; endedAt?: string };
  };
  /** Exact CloudFormation target observed with the credentials the deploy command will use. */
  deployTarget?:
    | {
        status: 'absent';
        accountId: string;
        stackName: string;
        projectName: string;
        stage: string;
        region: string;
      }
    | {
        status: 'updateable';
        accountId: string;
        stackName: string;
        projectName: string;
        stage: string;
        region: string;
        stackId: string;
        stackStatus: string;
        createdAt?: string;
        updatedAt?: string;
        /** The resources the stack runs now, by name. Absent when the stack does not say. */
        resources?: Array<{ name: string; type: string }>;
      }
    | {
        status: 'blocked';
        accountId: string;
        stackName: string;
        projectName: string;
        stage: string;
        region: string;
        reason: 'foreign-stack' | 'identity-mismatch' | 'unsafe-status' | 'incomplete-stack-data';
        stackId?: string;
        stackStatus?: string;
      }
    | { status: 'unverified'; stackName: string; stage: string; region: string; detail: string };
  /**
   * The configuration as edited by hand. While present it is what gets written and deployed. A TypeScript edit carries
   * its text, with `yaml` the configuration it evaluated to last. `error` says why the text does not parse or run.
   */
  configEdit?: ConfigEdit;
  /**
   * The secrets that exist where the deploy goes (found in AWS, or saved from this page), and whether the user said
   * the others do too. `lookup`: whether AWS was asked; `unavailable` when these credentials may not list secrets.
   * `failures`: what AWS said about each one that could not be saved. Absent: saving from the page is unavailable.
   */
  secrets?: {
    set: string[];
    confirmed: boolean;
    lookup?: 'checking' | 'done' | 'unavailable';
    failures?: Record<string, string>;
  };
  /** Signing in to AWS from this page with a profile that uses SSO: still running, or how it failed. */
  awsSignIn?:
    | { status: 'running'; way?: 'browser'; url?: string; code?: string; needsCode?: boolean; codeProblem?: string }
    | { status: 'failed'; way?: 'browser'; reason?: 'denied' | 'timeout' | 'permission' | 'other'; detail: string };
  /**
   * Setting up a profile that signs in through a company's IAM Identity Center from this page: the form, the sign-in
   * running with the address and code to approve, then the account and the role to choose.
   */
  awsSso?: {
    step: 'form' | 'signing-in' | 'choosing' | 'saving';
    startUrl: string;
    region: string;
    url?: string;
    code?: string;
    accounts?: Array<{ id: string; name?: string }>;
    accountId?: string;
    /** The roles in `accountId`; absent while they load. */
    roles?: string[];
    problem?: { field?: 'startUrl' | 'region' | 'account' | 'role'; detail: string };
  };
  /** Saving pasted AWS keys as a profile on this machine. */
  awsKeys?: { status: 'saving' | 'saved' | 'failed'; detail?: string; profile?: string };
  /**
   * Secrets left out of the configuration, by name, until they are put back: ones the app looks fine without, and ones
   * the user removed. `dismissedVariables` is the variable the app reads each as.
   */
  dismissedSecrets?: string[];
  dismissedVariables?: Record<string, string>;
  /** Folders below the project that look like apps, offered when nothing was found here. */
  nearbyApps?: string[];
  /** What each of `nearbyApps` is written in, by folder, when its files say ("Node.js", "Go"). */
  nearbyAppKinds?: Record<string, string>;
  timeline: Array<{ kind: string; label: string }>;
  facts?: {
    services: WizardService[];
    dependencies: WizardDependency[];
    existingDeployments: WizardExistingDeployment[];
    decisions: WizardDecision[];
  };
  composition?: {
    resources: Record<string, { type: string; properties: Record<string, unknown> }>;
    provenance: Record<string, { reason: string; evidence: Array<{ file: string; line: number; quote: string }> }>;
    gaps: Array<{ subject: string; message: string }>;
    /** Settings the code reads with no fallback that nothing in the file sets, by service. */
    unsetSettings: Array<{
      serviceName: string;
      resourceName: string;
      variableName: string;
      evidence: Array<{ file: string; line: number; quote: string }>;
    }>;
    deployable: boolean;
    /**
     * What this would cost per month, once the estimate comes back.
     *
     * Absent until then, and absent for good if the machine is offline. The review screen renders
     * without it rather than waiting for it.
     */
    price?: PriceEstimate;
    /** The price service did not answer for this configuration; nothing else depends on it. */
    priceUnavailable?: boolean;
    /** Infrastructure choices whose every answer composes the same file, so the page does not ask them. */
    inertChoices?: string[];
    /**
     * The configuration file exactly as saving it will write it.
     *
     * YAML arrives with the composition; the TypeScript rendering is formatted server-side and
     * lands a beat later, so it is optional until then.
     */
    configText?: { yaml: string; typescript?: string };
  };
  answers: Record<string, string>;
  error?: string;
};

export type PriceEstimate = {
  monthly: string;
  byResource: Record<string, string>;
  region: string;
  /** What each other answer to a choice changes the monthly price by, by choice and answer. */
  options?: Record<string, Record<string, string>>;
  /** The fixed monthly total as a number. Absent when the estimate is incomplete. */
  flatMonthly?: number;
  /** Each resource's fixed monthly amount, by name. Absent for a resource that could not be priced. */
  resourceFlat?: Record<string, number>;
  /** For a resource that scales, its fixed monthly amount at the configured maximum, by name. */
  resourceUpTo?: Record<string, number>;
  /** What each resource's price is made of: its instance, storage, requests. */
  lines?: Record<string, CostLine[]>;
  /** What each option of each priced setting would cost: the resource's amount and the stack's, by option value. */
  settings?: Record<string, Record<string, Record<string, { resource?: number; total?: number }>>>;
  /** Each resource's fixed monthly amount if the stage slept all month. Absent when a visit could not wake it. */
  sleep?: { resourceFlat: Record<string, number>; savesMonthly: number; databases: number };
};

/** One product of a resource's price, as the estimator names it ("RDS-instance-db.t4g.micro-postgres"). */
export type CostLine = {
  name: string;
  priceModel: string;
  /** The fixed monthly amount, for a flat-priced product. */
  monthly?: number;
  /** The rate, for a product billed by use, per `unit`. */
  rate?: number;
  unit?: string;
  /** How many units the configuration asks for: two instances, 20 GB. */
  quantity?: number;
};

/**
 * A repository file as the CLI lets the page show it: only one the analysis read or cited, with `.env` values and URL
 * credentials masked. `not-shown` names the file and says why its text is not there.
 */
/** A hand edit of the configuration, as the CLI holds it (`WizardState['configEdit']` in the CLI). */
export type ConfigEdit = {
  yaml: string;
  typescript?: string;
  error?: string;
  errorLine?: number;
  /** What compiling it says. Absent while the text does not parse, or when this CLI cannot compile. */
  check?: 'checking' | 'valid' | 'invalid';
  problems?: ConfigProblem[];
  /** The last configuration that worked, while this one is not known to. */
  workingYaml?: string;
  /** Settings the file's own code decides, by resource. */
  lockedSettings?: Record<string, string[]>;
  /** Why the last change asked for outside the text was not made to it. */
  refused?: string;
};

/** Something a deploy would refuse, and the line of the edited text it is on. */
export type ConfigProblem = { message: string; hint?: string; line?: number };

/** What the page asks of the file's text: an edit, the same file in the other format, or the generated one (`null`). */
export type ConfigTextEdit = { yaml: string } | { typescript: string } | { format: 'yaml' | 'typescript' } | null;

/** The template the configuration compiles to (`WizardTemplatePreview` in the CLI). */
export type TemplatePreview =
  | {
      status: 'ready';
      /** The configuration text it was compiled from. */
      config: string;
      text: string;
      /** The configuration's resource each logical ID belongs to; absent for the stack's shared ones. */
      owners: Record<string, string>;
      stage: string;
      region: string;
    }
  | { status: 'failed'; config: string; error: string }
  | { status: 'unavailable'; detail: string };

/** The repository's file names, as the CLI lists them for the scan (no dependencies, build output or ignored files). */
export type RepositoryTree = { files: string[]; truncated: boolean };

/** A request the CLI answered with a refusal. Its message is shown to the customer. */
export class SessionError extends Error {}

/** The sentence a refusal from the CLI carries, when it carries one. */
const refusalMessage = (body: unknown): string | undefined =>
  typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
    ? body.error
    : undefined;

/** The page's state in an answer of the CLI, which is built from the same source as this page. */
const answeredState = async (response: Response): Promise<WizardState> => response.json();

/** The link's one-time token was spent in another browser, so this page has no session. */
export class LinkUsedError extends Error {}

/**
 * Whether the CLI still answers. `reconnecting` is a hiccup of a few seconds; `stopped` means the CLI said goodbye or
 * has not answered since, and what the page shows will not change any more.
 */
export type ConnectionState = 'connected' | 'reconnecting' | 'stopped';

/** How long the event stream may be down before the page says the CLI has stopped. A reload of the CLI's bundle or a
 * busy machine takes less. */
const STOPPED_AFTER_MS = 4000;

/** Reads the handshake token out of the fragment and removes it from the address bar. */
const takeTokenFromFragment = (): string | undefined => {
  const match = /(?:^|[#&])token=([^&]+)/.exec(window.location.hash);
  if (match === null) return undefined;
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  return decodeURIComponent(match[1]!);
};

export type Session = {
  state: WizardState;
  /**
   * Begin reading the project with the chosen agent. Nothing is read before this. `again` reads a project that already
   * has a proposed configuration, and replaces it.
   */
  start: (agentId: string, modelId: string, again?: boolean) => Promise<WizardState>;
  /** Stop the analysis that runs. */
  stopAnalysis: () => Promise<WizardState>;
  /** Go on in an app folder below this one: the CLI starts a wizard for it, and this page loads it. */
  openFolder: (folder: string) => Promise<void>;
  /** Change one explicit infrastructure choice. The configuration and price are rebuilt from it. */
  setPreference: (change: DeploymentPreferenceChange) => Promise<WizardState>;
  /** Change one setting of one resource: its size, a standby copy, a domain. The CLI checks it against what it offers. */
  setSetting: (change: SettingChange) => Promise<WizardState>;
  /** Write the configuration to the repository, in the format chosen on the Review step. */
  write: (format: 'yaml' | 'typescript') => Promise<WizardState>;
  /** Deploy it. Besides connecting a coding agent, the only thing here that changes anything outside the repository. */
  deploy: (
    stage: string,
    region: string,
    expected: { kind: 'check' | 'create' } | { kind: 'update'; stackId: string },
    /** Connect the AWS account to the person's organization first, where `connectsOnDeploy` says it would. */
    connectAwsAccount?: boolean
  ) => Promise<WizardState>;
  /** Write a deployment pipeline for the project's git host. */
  pipeline: (stage: string, region: string) => Promise<WizardState>;
  /**
   * Create the AWS identity the pipeline deploys as. An access key made for a user comes back here once, and nowhere
   * else: the caller shows it and lets it go.
   */
  pipelineAccess: (newKey: boolean) => Promise<{ accessKey?: AccessKey }>;
  /** Connect the coding agent picked on the Start step to Stacktape, at user level. */
  connectCodingAgent: () => Promise<WizardState>;
  /** Re-check AWS credentials and the Stacktape sign-in, after the user fixed one in a terminal. */
  recheck: () => Promise<WizardState>;
  /** Pick the region the file declares, before it is written. The preview follows; the new price arrives later. */
  setRegion: (region: string) => Promise<WizardState>;
  /** Take one step of signing in to Stacktape. What it led to is in the returned state's `signIn`. */
  signIn: (request: SignInRequest) => Promise<WizardState>;
  /** Says that the sign-up box is on the screen, for the CLI to count. Nothing waits for it. */
  accountBoxShown: (screen: AccountBoxScreen) => void;
  /**
   * Accept the Console offer after a deploy (sign in when needed, then connect the AWS account), or set it aside.
   * Accepting while signed out starts the sign-in, so the returned state carries its first step.
   */
  connectConsole: () => Promise<WizardState>;
  answer: (questionId: string, value: string) => Promise<WizardState>;
  /** Replaces the generated configuration with hand-edited text, or goes back to the generated one with `null`. */
  setConfigText: (edit: ConfigTextEdit) => Promise<WizardState>;
  /** The CloudFormation template the configuration under review compiles to, compiled offline by the CLI. */
  readTemplate: () => Promise<TemplatePreview>;
  /**
   * Stores one secret in the user's AWS account. The value goes to the CLI on this machine and nowhere else. One that
   * already exists is kept unless `replace`.
   */
  setSecret: (name: string, value: string, replace: boolean) => Promise<WizardState>;
  /** The user says the secrets the configuration reads already exist, or takes that back. */
  confirmSecrets: (confirmed: boolean) => Promise<WizardState>;
  /** Asks AWS again which of the secrets the configuration reads exist. */
  checkSecrets: () => Promise<WizardState>;
  /**
   * Signs in to AWS on this machine: again with the profile the deploy uses (`start`), for the first time on AWS's own
   * sign-in page (`browser`), with the code that page showed (`code`), or stops a sign-in still running.
   */
  signInToAws: (action: AwsSignInAction) => Promise<WizardState>;
  /** The company sign-in of the page: start it, stop it, pick an account, save the profile with a role. */
  awsSso: (request: AwsSsoRequest) => Promise<WizardState>;
  /** Saves pasted AWS access keys as a profile on this machine and checks the identity again. */
  saveAwsKeys: (accessKeyId: string, secretAccessKey: string) => Promise<WizardState>;
  /** Deploys with another AWS profile on this machine. The identity and the target are checked again. */
  setAwsProfile: (profile: string) => Promise<WizardState>;
  /** Deploys to an AWS account connected to Stacktape instead of with a profile on this machine. */
  setAwsConnectedAccount: (name: string) => Promise<WizardState>;
  /** Removes a secret from the configuration (the variables that read it), or puts it back. */
  dismissSecret: (name: string, dismissed: boolean) => Promise<WizardState>;
  /** The repository's file names, for the tree the scan draws. Names only. */
  readTree: () => Promise<RepositoryTree>;
  /**
   * What the project's `.env` sets for the secrets the configuration reads, for "Use the values from .env". Held in
   * memory by the page only; saved only when the user saves them, through `setSecret`.
   */
  readEnvironmentValues: () => Promise<
    { file: string; values: Array<{ name: string; value: string }> } | { file: undefined }
  >;
  /** Calls back on every server-pushed update and connection transition. */
  subscribe: (
    onState: (state: WizardState) => void,
    onConnectionState?: (state: ConnectionState) => void
  ) => () => void;
};

export const connect = async (): Promise<Session> => {
  const token = takeTokenFromFragment();

  // Two ways in, tried in order, because the token is single-use and gets spent by whichever load
  // happens first — often the one the CLI performs when it opens your browser for you. Insisting on
  // the token would then make an ordinary reload, or opening the same link in a second tab, look
  // like the session had ended.
  let response: Response | undefined;
  if (token !== undefined) {
    response = await fetch(`/api/handshake?token=${encodeURIComponent(token)}`, { method: 'POST' });
  }
  if (response === undefined || !response.ok) {
    // Either there was no token, or it had already been spent. Both are fine if this browser is
    // already holding the session cookie.
    response = await fetch('/api/session');
  }

  if (!response.ok) throw new LinkUsedError();

  const { csrfToken, state } = (await response.json()) as { csrfToken: string; state: WizardState };
  allowCrashReports(csrfToken);
  setCliCommand(state.cliCommand ?? 'stacktape');
  let current = state;
  const listeners = new Set<(next: WizardState) => void>();

  /**
   * Apply a state, unless something newer has already been applied.
   *
   * Two channels deliver state — the reply to a request this page made, and the event stream — and
   * they race. A reply describes the moment the request was handled; by the time its body has been
   * read, a run that finished in the meantime has already pushed something newer. Applying the reply
   * afterwards rewinds the page to a phase that has been left behind, and nothing arrives later to
   * correct it. So the newest revision wins, whichever channel it came from.
   */
  const publish = (next: WizardState) => {
    if ((next.revision ?? 0) < (current.revision ?? 0)) return;
    current = keepPriceWhileRepricing(current, next);
    for (const listener of listeners) listener(current);
  };

  const post = (path: string, body: unknown) =>
    fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify(body)
    });

  return {
    get state() {
      return current;
    },
    start: async (agentId, modelId, again = false) => {
      const started = await fetch('/api/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ agentId, modelId, ...(again ? { again } : {}) })
      });
      if (!started.ok) {
        throw new SessionError("Couldn't start the analysis. Try again.");
      }
      const next = (await started.json()) as WizardState;
      publish(next);
      return current;
    },
    write: async (format) => {
      const wrote = await fetch('/api/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ format })
      });
      if (!wrote.ok) {
        throw new SessionError("Couldn't save the file. Check that your project folder is writable, then try again.");
      }
      publish((await wrote.json()) as WizardState);
      return current;
    },
    deploy: async (stage, region, expected, connectAwsAccount = false) => {
      const deploying = await fetch('/api/deploy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ stage, region, expected, connectAwsAccount })
      });
      if (!deploying.ok) {
        const problem = (await deploying.json().catch(() => ({}))) as { error?: string };
        throw new SessionError(
          problem.error ?? "Couldn't start the deploy. Check the settings above, or deploy from your terminal."
        );
      }
      publish((await deploying.json()) as WizardState);
      return current;
    },
    pipeline: async (stage, region) => {
      const written = await fetch('/api/pipeline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ stage, region })
      });
      if (!written.ok) {
        throw new SessionError(
          "Couldn't create the pipeline file. Check that your project folder is writable, then try again."
        );
      }
      publish((await written.json()) as WizardState);
      return current;
    },
    pipelineAccess: async (newKey) => {
      const answered = await post('/api/pipeline-access', { newKey });
      if (!answered.ok) throw new SessionError("Couldn't set up AWS access. Try again.");
      const { state: next, accessKey }: { state: WizardState; accessKey?: AccessKey } = await answered.json();
      publish(next);
      return accessKey === undefined ? {} : { accessKey };
    },
    connectCodingAgent: async () => {
      const connected = await fetch('/api/coding-agent-setup', {
        method: 'POST',
        headers: { 'x-csrf-token': csrfToken }
      });
      if (!connected.ok) {
        throw new SessionError(`Couldn't add Stacktape to your coding agent. Try again, or run ${cli('mcp add')}.`);
      }
      publish((await connected.json()) as WizardState);
      return current;
    },
    setPreference: async (change) => {
      const changed = await fetch('/api/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify(change)
      });
      if (!changed.ok) {
        throw new SessionError('That infrastructure choice could not be applied.');
      }
      publish((await changed.json()) as WizardState);
      return current;
    },
    setSetting: async (change) => {
      const changed = await fetch('/api/setting', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify(change)
      });
      if (!changed.ok) {
        throw new SessionError("Couldn't update that setting.");
      }
      publish((await changed.json()) as WizardState);
      return current;
    },
    stopAnalysis: async () => {
      const stopped = await fetch('/api/stop-analysis', {
        method: 'POST',
        headers: { 'x-csrf-token': csrfToken }
      });
      if (!stopped.ok) throw new SessionError("Couldn't stop the analysis. Try again.");
      publish((await stopped.json()) as WizardState);
      return current;
    },
    openFolder: async (folder) => {
      const opened = await fetch('/api/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ folder })
      });
      if (!opened.ok) throw new SessionError("Couldn't open that folder. Try again.");
      const { hash } = (await opened.json()) as { hash: string };
      window.history.replaceState(null, '', `/${hash}`);
      window.location.reload();
      // Nothing here is current any more, so what was clicked stays busy until the folder's page replaces this one.
      await new Promise(() => {});
    },
    recheck: async () => {
      const checked = await fetch('/api/recheck', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: '{}'
      });
      if (!checked.ok) {
        throw new SessionError("Couldn't run the check. Try again.");
      }
      publish((await checked.json()) as WizardState);
      return current;
    },
    setRegion: async (region) => {
      const priced = await fetch('/api/region', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ region })
      });
      if (!priced.ok) {
        throw new SessionError("Couldn't switch to that region. Try another one.");
      }
      publish((await priced.json()) as WizardState);
      return current;
    },
    signIn: async ({ route, ...body }) => {
      const stepped = await fetch(`/api/sign-in/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify(body)
      });
      if (!stepped.ok) {
        const problem = (await stepped.json().catch(() => ({}))) as { error?: string };
        throw new SessionError(problem.error ?? "Couldn't continue signing in. Try again.");
      }
      publish((await stepped.json()) as WizardState);
      return current;
    },
    accountBoxShown: (screen) =>
      void fetch(`/api/account-box/${screen}`, { method: 'POST', headers: { 'x-csrf-token': csrfToken } }).catch(
        () => {}
      ),
    connectConsole: async () => {
      const changed = await fetch('/api/console-connection/connect', {
        method: 'POST',
        headers: { 'x-csrf-token': csrfToken }
      });
      if (!changed.ok) {
        throw new SessionError(`Couldn't connect to the Console. Try again, or run ${cli('connect')}.`);
      }
      publish((await changed.json()) as WizardState);
      return current;
    },
    setConfigText: async (edit) => {
      const changed = await post('/api/config-text', edit ?? { yaml: null });
      if (!changed.ok) throw new SessionError("Couldn't apply your config edit.");
      publish((await changed.json()) as WizardState);
      return current;
    },
    setSecret: async (name, value, replace) => {
      const saved = await post('/api/secret', { name, value, replace });
      if (!saved.ok) {
        const problem = (await saved.json().catch(() => ({}))) as { error?: string };
        throw new SessionError(
          problem.error ?? "Couldn't save the secret to AWS. Check your AWS credentials and permissions."
        );
      }
      publish((await saved.json()) as WizardState);
      return current;
    },
    confirmSecrets: async (areThere) => {
      const confirmed = await post('/api/secrets/confirm', { confirmed: areThere });
      if (!confirmed.ok) throw new SessionError("Couldn't save that choice. Try again.");
      publish((await confirmed.json()) as WizardState);
      return current;
    },
    checkSecrets: async () => {
      const checked = await post('/api/secrets/check', {});
      if (!checked.ok) throw new SessionError('AWS could not be asked.');
      publish((await checked.json()) as WizardState);
      return current;
    },
    awsSso: async (request) => {
      const answered = await post('/api/aws-sso', request);
      if (!answered.ok) {
        const problem: unknown = await answered.json().catch(() => ({}));
        throw new SessionError(refusalMessage(problem) ?? "Couldn't sign in to AWS. Try again.");
      }
      publish(await answeredState(answered));
      return current;
    },
    signInToAws: async (action) => {
      const started =
        typeof action === 'object'
          ? await post('/api/aws-sign-in/code', { code: action.code })
          : await post(`/api/aws-sign-in/${action}`, {});
      if (!started.ok) {
        const problem: unknown = await started.json().catch(() => ({}));
        throw new SessionError(refusalMessage(problem) ?? "Couldn't start AWS sign-in.");
      }
      publish((await started.json()) as WizardState);
      return current;
    },
    saveAwsKeys: async (accessKeyId, secretAccessKey) => {
      const saved = await post('/api/aws-keys', { accessKeyId, secretAccessKey });
      if (!saved.ok) {
        const problem = (await saved.json().catch(() => ({}))) as { error?: string };
        throw new SessionError(problem.error ?? "Couldn't save your access keys.");
      }
      publish((await saved.json()) as WizardState);
      return current;
    },
    setAwsProfile: async (profile) => {
      const switched = await post('/api/aws-profile', { profile });
      if (!switched.ok) {
        const problem = (await switched.json().catch(() => ({}))) as { error?: string };
        throw new SessionError(problem.error ?? "Couldn't switch to that AWS profile. Try another one.");
      }
      publish((await switched.json()) as WizardState);
      return current;
    },
    setAwsConnectedAccount: async (name) => {
      const switched = await post('/api/connected-account', { name });
      if (!switched.ok) {
        const problem = (await switched.json().catch(() => ({}))) as { error?: string };
        throw new SessionError(problem.error ?? "Couldn't switch to that AWS account. Try another one.");
      }
      publish((await switched.json()) as WizardState);
      return current;
    },
    dismissSecret: async (name, dismissed) => {
      const changed = await post('/api/secret-dismiss', { name, dismissed });
      if (!changed.ok) {
        throw new SessionError(
          dismissed
            ? "Couldn't remove that secret from config. Edit the file directly instead."
            : "Couldn't add that secret back to config. Edit the file directly instead."
        );
      }
      publish((await changed.json()) as WizardState);
      return current;
    },
    answer: async (questionId, value) => {
      const answered = await fetch('/api/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ id: questionId, value })
      });
      if (!answered.ok) {
        throw new SessionError("Couldn't save that choice.");
      }
      const next = (await answered.json()) as WizardState;
      publish(next);
      // `current`, not `next`: the reply may already have been superseded by the stream, and the
      // caller should be told what the page is showing rather than what this request happened to see.
      return current;
    },
    readTemplate: async () => {
      const read = await fetch('/api/template', { headers: { 'x-csrf-token': csrfToken } });
      if (!read.ok) throw new SessionError('The template could not be compiled.');
      return (await read.json()) as TemplatePreview;
    },
    readTree: async () => {
      const read = await fetch('/api/tree', { headers: { 'x-csrf-token': csrfToken } });
      if (!read.ok) throw new SessionError("Couldn't read the project files. Check your terminal and try again.");
      return (await read.json()) as RepositoryTree;
    },
    readEnvironmentValues: async () => {
      const read = await fetch('/api/environment-values', { headers: { 'x-csrf-token': csrfToken } });
      if (!read.ok) return { file: undefined };
      return (await read.json()) as
        | { file: string; values: Array<{ name: string; value: string }> }
        | { file: undefined };
    },
    subscribe: (onState, onConnectionState) => {
      listeners.add(onState);
      // One EventSource per subscriber is wasteful, but a wizard has one subscriber and the
      // alternative is a shared connection with its own lifecycle to get wrong.
      const stream = new EventSource('/api/events');
      let connection: ConnectionState | undefined;
      let stopTimer: ReturnType<typeof setTimeout> | undefined;
      const become = (next: ConnectionState) => {
        if (next !== 'reconnecting') {
          clearTimeout(stopTimer);
          stopTimer = undefined;
        }
        if (connection === next) return;
        connection = next;
        onConnectionState?.(next);
      };
      stream.addEventListener('open', () => become('connected'));
      // EventSource retries by itself, also after the page said "stopped". Naming the state prevents a dead CLI or
      // a broken tunnel from looking like a long operation whose progress simply stopped.
      stream.addEventListener('error', () => {
        if (stream.readyState === EventSource.CLOSED) return become('stopped');
        if (connection === 'stopped') return;
        become('reconnecting');
        stopTimer ??= setTimeout(() => become('stopped'), STOPPED_AFTER_MS);
      });
      // The CLI's goodbye: Ctrl+C in the terminal, or its idle timer. Nothing to wait for.
      stream.addEventListener('closed', () => {
        stream.close();
        become('stopped');
      });
      // Sent when the bundle on disk changes, so working on the wizard does not mean restarting the
      // CLI and losing the session to see a style change.
      stream.addEventListener('reload', () => window.location.reload());
      stream.addEventListener('message', (event) => {
        try {
          publish(JSON.parse(event.data) as WizardState);
        } catch {
          // A malformed frame is not worth tearing the page down for; the next one will be fine.
        }
      });
      return () => {
        clearTimeout(stopTimer);
        stream.close();
        listeners.delete(onState);
      };
    }
  };
};
