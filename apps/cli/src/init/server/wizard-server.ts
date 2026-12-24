/**
 * The localhost server the wizard page talks to.
 *
 * Bound to loopback on a random port, reachable for exactly one session, and gone when that session
 * ends. It holds the run's state, streams progress to the page, and takes the user's answers back.
 *
 * The transport split is deliberate: request/response for everything the page asks for, and one
 * long-lived Server-Sent Events stream for the firehose. SSE rather than WebSockets because a
 * one-way stream is all this needs, it reconnects by itself, and it leaves nothing to unwind when
 * the CLI process wants to exit.
 */

import type { InitAccountScreen } from '@stacktape/analytics/events';
import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { isRecord } from '@utils/misc';
import { extname, join, normalize } from 'node:path';
import { promisify } from 'node:util';
import { brotliDecompress } from 'node:zlib';
import type { DeployTargetObservation } from '../deploy/stack-expectation';
import type { PriceEstimate } from '../pricing';
import type { FileView } from './file-view';
import { parsePageCrash, type PageCrash } from './page-crash';
import type { ChangedLines } from './merge-text';
import type { ConfigProblem } from './config-check';
import type { RepositoryTree } from './repository-tree';
import type { EnvironmentValues } from './environment-values';
import {
  isDeploymentPreferenceChange,
  type DeploymentPreferenceChange,
  type DeploymentPreferences
} from '@stacktape/config-inference/compose/preferences';
import { isSettingChange, type SettingChange } from '@stacktape/config-inference/compose/resource-settings';
import {
  createSessionSecrets,
  isOwnHost,
  isSameOrigin,
  readCookie,
  secretsMatch,
  SECURITY_HEADERS,
  sessionCookie,
  type SessionSecrets
} from './security';
import {
  SIGN_IN_RETURN_PAGE_POLICY,
  SIGN_IN_RETURN_PATH,
  signInReturnAddress,
  signInReturnPage
} from './sign-in-return';
import { parseSignInAction, type WizardSignIn, type WizardSignInAction } from './wizard-sign-in';
import type { DeployResource } from './deploy-resources';

/**
 * One way of reading the project, offered on the first screen.
 *
 * Sent to the page rather than chosen by it: the page picks an id from this list and nothing else,
 * so no string typed in a browser ever reaches a command line.
 */
export type WizardAgentOption = {
  id: string;
  label: string;
  /** As the agent's own CLI reported it. Absent for the no-agent option. */
  version?: string;
  description: string;
  models: Array<{ id: string; label: string; description: string }>;
  recommended?: boolean;
  /** Recommended because it is the agent used most on this machine, out of several. */
  mostUsed?: true;
  /** One Stacktape can drive that is not on this machine: listed so the page can say so, never started. */
  installed?: false;
};

/**
 * What AWS says about this machine's credentials.
 *
 * The account id and the principal ARN are shown to the user before they deploy, because "which
 * account" is the one thing they must confirm and the one thing no tool should assume. No secret is
 * involved: this is the identity, never the credentials behind it.
 */
export type WizardAwsIdentity =
  | {
      available: true;
      accountId: string;
      /** Who the credentials sign in as. Absent for a connected account, which Stacktape signs in to. */
      arn?: string;
      region?: string;
      /** The AWS profile these credentials came from, when one was selected rather than environment variables. */
      profile?: string;
      /**
       * Set: no credentials of this machine are used. The deploy reaches this connected account through Stacktape's
       * short-lived credentials (`--aws-account <name>`), by its name in Stacktape.
       */
      connectedAccount?: string;
      /** The account's alias (IAM account alias), the name people know it by, when the credentials may read it. */
      accountAlias?: string;
    }
  | {
      available: false;
      /** `choose-account`: several accounts are connected to the Stacktape organization, and none is picked yet. */
      reason: 'no-credentials' | 'rejected' | 'choose-account';
      detail: string;
      profile?: string;
    };

/** Why a browser sign-in failed, for the page's sentence: what AWS said, or anything else (then `detail`). */
export type WizardAwsSignInFailure = 'denied' | 'timeout' | 'permission' | 'other';

/**
 * An AWS profile on this machine, by name, as `~/.aws/config` and `~/.aws/credentials` declare it. Never its keys: `kind`
 * says only how it signs in, so the page can say "SSO" or "access key" beside the name.
 */
export type WizardAwsProfile = { name: string; kind: 'sso' | 'login' | 'keys' | 'role' | 'other'; region?: string };

/**
 * The Stacktape Console, after a successful deploy.
 *
 * `linked`: the deploy ran signed in, so the stage is already in the Console. Every other status belongs to a deploy
 * that ran on this machine's AWS credentials alone, and says how far connecting it to the Console has got. Connecting
 * signs in when needed, then connects the AWS account; nothing deployed changes.
 */
export type WizardConsoleConnection =
  | { status: 'linked' | 'offered' | 'signing-in' | 'connecting' | 'connected' }
  | { status: 'failed'; detail: string };

/**
 * A deploy in progress or finished.
 *
 * `events` is the CLI's own JSONL stream, forwarded in order, without its `resource` records (folded into `resources`)
 * and with only the newest progress tick of each activity (`deploy-resources.ts`). The page builds its view from it,
 * the same way Console does — one protocol, two renderers, no third description of what a deploy is.
 */
export type WizardDeployment = {
  /** `repairing` means the deploy failed and the agent is working out what we got wrong. */
  status: 'running' | 'repairing' | 'succeeded' | 'failed';
  stage: string;
  region: string;
  /** The command that was run, so anyone can reproduce or resume it in a terminal. */
  commandLine: string;
  /** When this attempt began. The event list is capped, so its first entry cannot say. */
  startedAt?: string;
  events: unknown[];
  /**
   * Every AWS resource of this attempt's stack operation, from its `stack` and `resource` records: planned, then each
   * at its latest state. Kept whole however long the deploy runs: `events` is capped, and holds no `resource` records.
   */
  resources?: DeployResource[];
  /** Output that was not part of the protocol: stderr, and anything unparseable. */
  lines: string[];
  /** Present once the deploy has finished. */
  outcome?: { ok: boolean; code: string; message: string };
  /**
   * One entry per failed attempt the agent was asked to explain.
   *
   * `applied: false` means it had nothing to change, which is why the deploy stopped rather than
   * trying again — the same configuration would fail the same way. `changedResources` names what a
   * repair rewrote, computed by diffing the compositions — never the agent's own words — so the page
   * can say what was deployed the second time differs from what was reviewed, and where.
   * `needsApproval` means the file changed but the user has not approved deploying it yet.
   */
  repairs?: Array<{
    attempt: number;
    applied: boolean;
    needsApproval?: true;
    changedResources?: string[];
    /** The lines of the file it changed. */
    changes?: ChangedLines[];
    /** The estimate before and after, when the repair changed the price. */
    price?: { before: PriceEstimate; after: PriceEstimate };
  }>;
  /**
   * Whether a failed deploy left its progress standing rather than rolling back.
   *
   * True only for a retry over an existing stack, where keeping the database that took eight
   * minutes is the point. The page must say so: resources that exist are resources that bill.
   */
  keptPartialProgress?: boolean;
  /**
   * What AWS is doing with a failed attempt it undoes: it deletes what a first deploy created and puts an update
   * back. The deploy reports the failure as that begins, so the session keeps looking at the stack afterwards.
   * `failed`: AWS could not undo it. Absent when the attempt is not undone, or nothing could look.
   */
  rollback?: 'running' | 'done' | 'failed';
  /** While `repairing`: the agent reads the code, or its fix waits for AWS to clear the failed attempt. */
  repairStep?: 'reading' | 'waiting';
  /** Typed deployed-resource URLs resolved after success, by resource; never scraped from repository output. */
  urls?: Array<{ resourceName: string; url: string }>;
  /**
   * Connecting the AWS account to the signed-in person's organization, the deploy's first step when they pressed Deploy
   * signed in with that account not connected. `failed`: the deploy went on without a Console connection.
   */
  connection?: { status: 'running' | 'connected' | 'failed'; accountId: string; startedAt: string; endedAt?: string };
};

/**
 * The CloudFormation template the configuration under review compiles to (`template-preview/`), or why it does not.
 * `config` is the configuration text it was compiled from, so the page knows which edit it describes.
 */
export type WizardTemplatePreview =
  | {
      status: 'ready';
      config: string;
      /** The template as `stacktape synth` writes it, its resources grouped by the configuration's resource. */
      text: string;
      /** The resource of the configuration each logical ID was created for; absent for the stack's shared ones. */
      owners: Record<string, string>;
      stage: string;
      region: string;
    }
  | { status: 'failed'; config: string; error: string }
  /** Nothing to compile yet, or the file does not parse. */
  | { status: 'unavailable'; detail: string };

/** The AWS identity a written pipeline deploys as, and how far creating it has got. */
export type WizardPipelineAccess = {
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

export type WizardState = {
  /**
   * Increments on every publish. Assigned by the server; callers never set it.
   *
   * The page learns the state two ways — the reply to a request it made, and the event stream — and
   * those can arrive out of order. A reply is a snapshot from when the request was *handled*, and a
   * run that finishes while that reply is still being read will have pushed something newer. Without
   * a version, applying the reply last silently rewinds the page to a phase the run has left, and it
   * stays there: nothing else is coming. This is the number that lets the page drop what is old.
   */
  revision?: number;
  phase: 'ready' | 'analysing' | 'reviewing' | 'failed';
  projectName: string;
  /** The directory about to be read, so the first screen can say exactly what it will look at. */
  repositoryPath?: string;
  /**
   * A configuration already in the repository, if there is one.
   *
   * Known before anything is written so the Review step can say which filename it is about to create
   * — being told afterwards that the file is not the one you expected is a bad way to find out.
   */
  existingConfig?: string;
  /** The connected AWS account the deploy goes to (the one in use, or `--awsAccount`); copyable commands name it. */
  awsAccount?: string;
  /** The AWS accounts connected to the Stacktape organization that the page can deploy to, and the one picked. */
  awsConnectedAccounts?: { available: Array<{ name: string; accountId: string }>; selected?: string };
  /** The Console the CLI talks to, without a trailing slash. Links on the page go there, not always to production. */
  consoleUrl?: string;
  /** How a Stacktape command is typed on this machine (`npx stacktape`). `stacktape` when absent. */
  cliCommand?: string;
  /** The project has a `package.json`, which saving a TypeScript configuration changes too. */
  hasPackageJson?: boolean;
  /** How the project can be read, best first. Offered before anything runs. */
  agents?: WizardAgentOption[];
  /** What the user picked on the first screen. */
  choice?: { agentId: string; modelId: string };
  /** When the latest analysis began (ISO time). A page that reloads during it counts from there. */
  analysisStartedAt?: string;
  /**
   * What the scan found by itself, while the agent still works on the rest: the resources it would propose now, the
   * services they run and, a moment later, their price. Absent once the analysis has ended.
   */
  draft?: unknown;
  /** What the scan read before any agent ran: how many files, and the first of them by name. Set once it is done. */
  scan?: { fileCount: number; files: string[] };
  /** The tokens the agent has used in this analysis (`agent/token-count.ts`). Absent when it did not run or say. */
  analysisTokens?: number;
  /** How much infrastructure this configuration is sized for. */
  mode?: 'low-cost' | 'standard' | 'production';
  /** Explicit choices shown beside the configuration and its current price. */
  preferences?: DeploymentPreferences;
  /** Fact-aware defaults used to mark the recommended card without overriding a changed choice. */
  recommendedPreferences?: DeploymentPreferences;
  /** The database engine versions RDS offers, newest first, by engine: what the version setting lists. */
  engineVersions?: Record<string, string[]>;
  /**
   * The configuration on disk, once the user has asked for it.
   *
   * `existingPath` is set when the repository already had a configuration, which is why the file
   * written is a `.generated.` one — the page has to say so rather than imply the project is ready.
   */
  configFile?: {
    path: string;
    filename: string;
    format: 'yaml' | 'typescript';
    existingPath?: string;
    region?: string;
  };
  /**
   * The region the configuration declares: the written file's, otherwise the one writing it would declare. That is
   * the region the user picked, else the one this machine's AWS setup names, else the pricing default.
   */
  region?: string;
  /** Who this machine is to AWS, resolved before the deploy step offers a button. */
  awsIdentity?: WizardAwsIdentity;
  /**
   * The AWS profiles on this machine and the one the wizard uses. `selected` is absent while the wizard uses the profile
   * the CLI would pick by itself (`AWS_PROFILE`, the Stacktape default, else `default`), which `awsIdentity.profile`
   * names. Absent when profiles cannot be listed or switched here.
   */
  awsProfiles?: { available: WizardAwsProfile[]; selected?: string };
  /**
   * Whether Docker answers on this machine. A release command on an SSR site builds an image, so the page offers it as
   * the migration runner only when it does. Absent until checked.
   */
  docker?: { available: boolean };
  /**
   * Whether this machine is signed in to Stacktape. Neither generating nor deploying needs it: signed out, the deploy
   * runs on this machine's AWS credentials alone. Absent while checking.
   *
   * `email` and `organization` are who the account check found, when it said: enough for the page
   * to confirm which account a deploy will run as.
   */
  stacktapeAccount?: {
    signedIn: boolean;
    detail: string;
    email?: string;
    organization?: string;
    /**
     * Signed in: whether deploys from this page go through the Console, which records them for the organization. False
     * while the AWS account they go to is not connected to it: they then run on this machine's AWS credentials alone.
     */
    deploysThroughConsole?: boolean;
    /**
     * Signed in, with the AWS account not connected: the Deploy button connects it first, unless the page asks it not
     * to. Absent when the session cannot tell, cannot connect, or tried once already.
     */
    connectsOnDeploy?: boolean;
  };
  /**
   * Where signing in from this page has got to. Absent when the session cannot sign anyone in, which
   * leaves the terminal as the only way.
   */
  signIn?: WizardSignIn;
  /** The git host this project pushes to, when it is one we generate a pipeline for. */
  gitHost?: 'github' | 'gitlab' | 'bitbucket';
  /** Its `owner/name` there. */
  gitRepository?: string;
  /** The deployment pipeline, once one has been asked for. */
  pipeline?: {
    filename: string;
    host: string;
    authSummary: string;
    requiredSecrets: Array<{ name: string; description: string }>;
    existingPath?: string;
    /**
     * The AWS identity the pipeline deploys as, in the account the page deploys to: a role on GitHub, a user with an
     * access key elsewhere. Absent until that account is known.
     */
    access?: WizardPipelineAccess;
  };
  /** The deploy, once one has been asked for. */
  deployment?: WizardDeployment;
  /** The Console, offered or linked once a deploy has succeeded. Absent before that. */
  consoleConnection?: WizardConsoleConnection;
  /**
   * Connecting the coding agent picked on the Start step to Stacktape, offered once a deploy has succeeded. Absent
   * when no coding agent was picked. It changes that agent's user-level configuration, outside the repository, so it
   * happens only when the user clicks.
   */
  codingAgentSetup?: {
    agentId: string;
    label: string;
    status: 'offered' | 'running' | 'connected' | 'failed';
    /** The same change from a terminal. */
    command: string;
    detail?: string;
  };
  /** Exact target observed with the credential/account resolver the deploy child will use. */
  deployTarget?:
    | DeployTargetObservation
    | { status: 'unverified'; stackName: string; stage: string; region: string; detail: string };
  /**
   * The configuration as the user edited it by hand on the Review step. While present it is what gets written and
   * deployed, and the infrastructure settings that would regenerate the file are off.
   *
   * A YAML edit is `yaml`. A TypeScript edit is `typescript`, with `yaml` the configuration it evaluated to last, which
   * the diagram, the price and the secrets read. `error` says why the text does not parse or evaluate, `errorLine`
   * where, when known.
   *
   * `check` is what compiling it says, `problems` what is wrong with it; absent when this session cannot compile.
   * `workingYaml` is the last configuration that worked, present while this one does not: the page keeps showing it,
   * and its price, beside the text. `lockedSettings` are the settings the file has no one place for, by resource.
   * `refused` says why the last change asked for outside the text could not be made to it.
   */
  configEdit?: {
    yaml: string;
    typescript?: string;
    error?: string;
    errorLine?: number;
    check?: 'checking' | 'valid' | 'invalid';
    problems?: ConfigProblem[];
    workingYaml?: string;
    lockedSettings?: Record<string, string[]>;
    refused?: string;
  };
  /**
   * The secrets the page may save: which exist in AWS (found there, or saved from the page in this session), and
   * whether the user said the rest do too. `lookup` says whether AWS was asked which exist; `unavailable` means these
   * credentials may not list secrets. `failures` is what AWS said about each one that could not be saved.
   */
  secrets?: {
    set: string[];
    confirmed: boolean;
    lookup?: 'checking' | 'done' | 'unavailable';
    failures?: Record<string, string>;
  };
  /**
   * Secrets the user removed from the configuration on the Deploy step, by name: the variables that read them are gone
   * from the file, until they are put back.
   */
  dismissedSecrets?: string[];
  /** The variable the app reads each secret left out of the file as, by secret name. */
  dismissedVariables?: Record<string, string>;
  /**
   * Signing in to AWS from the page: again with the profile the deploy uses, as `stacktape aws login` does, or
   * (`way: 'browser'`) for the first time on AWS's own sign-in page as a root or IAM user, which ends in a new profile.
   * Running, with the address to open and the code to confirm (SSO) or a code to paste back (`needsCode`, when the
   * browser is on another computer); or how it failed. Never carries a credential, a token or an authorization code.
   */
  awsSignIn?:
    | {
        status: 'running';
        way?: 'browser';
        url?: string;
        code?: string;
        needsCode?: boolean;
        /** Why the pasted code could not be used. */
        codeProblem?: string;
      }
    | { status: 'failed'; way?: 'browser'; reason?: WizardAwsSignInFailure; detail: string };
  /**
   * Setting up a profile that signs in through a company's IAM Identity Center, from the page: the form, the sign-in
   * running with the address and code to approve, then the account and the role to choose. Never carries a token.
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
    /** What went wrong, under the field it is about when there is one. */
    problem?: { field?: 'startUrl' | 'region' | 'account' | 'role'; detail: string };
  };
  /** Saving pasted AWS access keys as a profile on this machine. Never carries the keys. */
  awsKeys?: { status: 'saving' | 'saved' | 'failed'; detail?: string; profile?: string };
  /** Folders below the project that look like apps of their own, for an analysis that found nothing to run. */
  nearbyApps?: string[];
  /** What each of `nearbyApps` is written in, by folder, when its marker files say ("Node.js", "Go"). */
  nearbyAppKinds?: Record<string, string>;
  /** Normalised agent timeline, newest last. */
  timeline: Array<{ kind: string; label: string }>;
  facts?: unknown;
  composition?: unknown;
  /** Answers already given, keyed by uncertainty id. */
  answers: Record<string, string>;
  error?: string;
};

/** What went wrong in front of the user during the session, for its summary (`../telemetry.ts`). */
export type WizardProblems = {
  /** The actions that failed at least once, by the name of their route; `analysis` for the scan itself. */
  failedActions: string[];
  pageCrashes: number;
};

/**
 * The actions whose request was answered and that failed later: the page learns it from the state. Signing in, to AWS
 * or to Stacktape, and connecting the AWS account end this way.
 */
const failedInState = (state: WizardState): string[] => [
  ...(state.phase === 'failed' ? ['analysis'] : []),
  ...(state.signIn !== undefined && 'error' in state.signIn && state.signIn.error !== undefined ? ['sign-in'] : []),
  ...(state.awsSignIn?.status === 'failed' ? ['aws-sign-in'] : []),
  ...(state.awsSso?.problem !== undefined ? ['aws-sso'] : []),
  ...(state.awsKeys?.status === 'failed' ? ['aws-keys'] : []),
  ...(state.consoleConnection?.status === 'failed' || state.deployment?.connection?.status === 'failed'
    ? ['console-connection']
    : [])
];

/** A page that crashes in a loop says it all in the first few. */
const MAX_REPORTED_CRASHES = 5;

export type WizardServerHooks = {
  /** Called when the page reports that it crashed. */
  onPageCrash?: (crash: PageCrash) => void;
  /** Called when the user answers a question. Returns the state to broadcast afterwards. */
  onAnswer: (uncertaintyId: string, value: string) => Promise<WizardState> | WizardState;
  /**
   * Called when the user starts the analysis.
   *
   * Publishes for itself rather than returning a state, because the run it kicks off outlives this
   * call: a state captured here would be a stale snapshot that overwrites whatever the run has
   * already reported by the time it is broadcast.
   */
  onStart: (choice: {
    agentId: string;
    modelId: string;
    mode?: 'low-cost' | 'standard' | 'production';
    /** Read a project that already has a proposed configuration once more, and replace it. */
    again?: boolean;
  }) => Promise<void> | void;
  /** Called when the user stops the analysis that runs. The page goes back to what it showed before it. */
  onStopAnalysis: () => Promise<WizardState> | WizardState;
  /** Called when the user picks one of `nearbyApps`. Answers with that folder's wizard, which this address serves next. */
  onOpenFolder?: (folder: string) => Promise<WizardServer>;
  /** Legacy mode endpoint retained for headless clients. The browser uses `onPreference`. */
  onMode: (mode: 'low-cost' | 'standard' | 'production') => Promise<WizardState> | WizardState;
  /** Called when one explicit infrastructure preference changes. */
  onPreference: (change: DeploymentPreferenceChange) => Promise<WizardState> | WizardState;
  /**
   * Called when one setting of one resource changes: its size, a standby copy, a domain. The session checks the value
   * against the settings that resource offers before anything is written. Absent, the route answers with the state.
   */
  onSetting?: (change: SettingChange) => Promise<WizardState> | WizardState;
  /** Called when the user asks for the configuration to be written, in the format they chose. */
  onWrite: (format: 'yaml' | 'typescript') => Promise<void> | void;
  /** Called when the user asks to deploy. Publishes for itself, like `onStart`. */
  onDeploy: (input: {
    stage: string;
    region: string;
    expected: { kind: 'check' | 'create' } | { kind: 'update'; stackId: string };
    /** The person agreed to connect the AWS account to their organization first (`connectsOnDeploy`). */
    connectAwsAccount?: boolean;
  }) => Promise<void> | void;
  /** Called when the user asks for a deployment pipeline for their git host. */
  onPipeline: (input: { stage: string; region: string }) => Promise<void> | void;
  /**
   * Called when the user has just signed in somewhere and wants the page to notice.
   *
   * Re-resolves the AWS identity and the Stacktape account. Exists so that "run stacktape login,
   * then come back" ends with a button rather than with reloading the page and hoping.
   */
  onRecheck: () => Promise<WizardState> | WizardState;
  /**
   * The region the user picked for the file before it is written. The preview and the price follow it; the price
   * arrives later.
   */
  onRegion?: (region: string) => Promise<WizardState> | WizardState;
  /**
   * Called for every step of signing in from the page: starting the sign-in, choosing an
   * organization, or cancelling.
   *
   * Publishes for itself, like `onDeploy`: the approval arrives minutes after the request that started it.
   */
  onSignIn: (action: WizardSignInAction) => Promise<void> | void;
  /**
   * A browser window came back from signing in, with its one-time code or the reason there is none. False when nothing
   * here waits for it.
   */
  onSignInReturn?: (returned: URLSearchParams) => boolean;
  /** Called when the page shows its sign-up box. Only counted. */
  onAccountBoxShown?: (screen: InitAccountScreen) => void;
  /** Called when the user asks to connect their coding agent to Stacktape. Publishes for itself, like `onDeploy`. */
  onCodingAgentSetup: () => Promise<void> | void;
  /**
   * Called when the user accepts the Console offer after a deploy. Publishes for itself, like `onSignIn`: signing in
   * and connecting finish minutes after the click. `returnAddress` is where a sign-in window can come back to, when
   * there is such a place.
   */
  onConnectConsole: (returnAddress: string | undefined) => Promise<void> | void;
  /**
   * The configuration edited by hand, in either format, or `null` to go back to the generated one. `format` rewrites
   * the edited file in the other format.
   */
  onConfigText?: (
    edit: { yaml: string } | { typescript: string } | { format: 'yaml' | 'typescript' } | null
  ) => Promise<WizardState> | WizardState;
  /**
   * The CloudFormation template the configuration under review compiles to, for the page's read-only view. Compiled
   * on this machine without AWS; absent when the session cannot compile.
   */
  onTemplate?: () => Promise<WizardTemplatePreview>;
  /** Sets one secret the configuration reads, in the user's AWS account. The value is never stored or logged here. */
  onSecret?: (input: { name: string; value: string; replace: boolean }) => Promise<WizardState> | WizardState;
  /** The user says the secrets the configuration reads already exist in their AWS account. */
  onSecretsConfirmed?: (confirmed: boolean) => Promise<WizardState> | WizardState;
  /** Asks AWS again which of the secrets the configuration reads exist. */
  onSecretsCheck?: () => Promise<WizardState> | WizardState;
  /**
   * Starts signing in to AWS with the profile the deploy uses (`start`), or for the first time in the browser
   * (`browser`), takes the code the AWS page showed (`code`), or stops a sign-in still running.
   */
  onAwsSignIn?: (action: 'start' | 'cancel' | 'browser' | { code: string }) => Promise<WizardState> | WizardState;
  /**
   * Creates the AWS identity the pipeline deploys as. An access key made for it comes back here once, beside the
   * state, and is kept nowhere else.
   */
  onPipelineAccess?: (input: { newKey: boolean }) => Promise<{
    state: WizardState;
    accessKey?: { accessKeyId: string; secretAccessKey: string };
  }>;
  /** The company sign-in of the page: start it, stop it, pick an account, save the profile with a role. */
  onAwsSso?: (
    request:
      | { action: 'start'; startUrl: string; region: string }
      | { action: 'cancel' }
      | { action: 'account'; accountId: string }
      | { action: 'save'; accountId: string; roleName: string }
  ) => Promise<WizardState> | WizardState;
  /** Saves pasted AWS access keys as a profile on this machine, then checks the identity again. */
  onAwsKeys?: (input: { accessKeyId: string; secretAccessKey: string }) => Promise<WizardState> | WizardState;
  /** Deploys with another AWS profile on this machine: checks who it is, then the target again. */
  onAwsProfile?: (profile: string) => Promise<WizardState> | WizardState;
  /** The user picked an AWS account connected to their Stacktape organization, by its name there. */
  onConnectedAccount?: (name: string) => Promise<WizardState> | WizardState;
  /**
   * Removes a secret the app does not need from the configuration (its variables and their `$Secret` references), or
   * puts it back. Refused while the file is edited by hand.
   */
  onDismissSecret?: (input: { name: string; dismissed: boolean }) => Promise<WizardState> | WizardState;
  /**
   * The text of a repository file this session has seen (see `file-view.ts`), for the page's code window. Absent when
   * the session has no repository on disk to read.
   */
  onFile?: (path: string) => Promise<FileView>;
  /**
   * The repository's file names (see `repository-tree.ts`), for the page to draw the project while it is read. Names
   * only. Absent when the session has no repository on disk.
   */
  onTree?: () => Promise<RepositoryTree>;
  /**
   * The values the project's `.env` sets for the secrets the configuration reads, for the Deploy step's "Use the values
   * from .env" (see `environment-values.ts`). They go to the page on this machine and, when the user saves them, into
   * their AWS account; never into a log. Absent when the session has no repository on disk.
   */
  onEnvironmentValues?: () => Promise<EnvironmentValues>;
};

const json = (response: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}) => {
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders
  });
  response.end(JSON.stringify(body));
};

const readBody = async (request: IncomingMessage, limitBytes = 64 * 1024): Promise<string> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    // A request without an encoding set streams buffers.
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += bytes.length;
    // A bounded read: this server is on the user's machine, but an unbounded one is a trivial way
    // for a stray page to exhaust its memory.
    if (total > limitBytes) throw new Error("Couldn't save that value because it's too large. Paste a shorter value.");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
};

/**
 * The fields of the JSON object a request sent. Another JSON value has none of the fields the routes read, so it reads
 * as an object without fields; `null` fails, as reading a field of it does.
 */
const readJsonFields = async (request: IncomingMessage, limitBytes?: number): Promise<Record<string, unknown>> => {
  const value: unknown = JSON.parse(await readBody(request, limitBytes));
  if (value === null) throw new TypeError('The request sent null instead of an object.');
  return isRecord(value) ? value : {};
};

/** Content types for the handful of things a built Vite bundle actually contains. */
/** The port a listening server is bound to. */
const portOf = (server: Server) => {
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : undefined;
};

/** What `/api/aws-sign-in/<action>` can ask for. */
const AWS_SIGN_IN_ACTIONS = ['start', 'cancel', 'browser', 'code'] as const;

/**
 * Reads one file of the wizard's interface. A release ships the larger ones brotli-compressed, with `.br` added to the
 * name (`copyInitWizardBundle`): the editor's files are 18 MB and most runs never open it. They are sent decompressed,
 * because the browser is on this machine and not every browser accepts brotli over HTTP.
 */
const readInterfaceFile = async (path: string) => {
  try {
    return await readFile(path);
  } catch {
    return promisify(brotliDecompress)(await readFile(`${path}.br`));
  }
};

const HTML_CONTENT_TYPE = 'text/html; charset=utf-8';
const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': HTML_CONTENT_TYPE,
  '.js': 'text/javascript; charset=utf-8',
  '.json': JSON_CONTENT_TYPE,
  '.svg': 'image/svg+xml',
  // The `stacktape` type declarations the TypeScript editor checks against (`stacktape-types/*.d.ts`).
  '.ts': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2'
};

export type WizardServer = {
  /** The URL to open, carrying the one-time token in its fragment. */
  url: string;
  port: number;
  /** Push a new state to every connected page. */
  publish: (state: WizardState) => void;
  /** The state as last published, for anyone summarising the session after the fact. */
  current: () => WizardState;
  /** What failed in front of the user so far. */
  problems: () => WizardProblems;
  /** Tell every connected page to reload itself. Used when the bundle on disk changes. */
  publishReload: () => void;
  close: () => Promise<void>;
  /**
   * Resolves once the server has shut down, however that came about.
   *
   * `idle` means the server closed itself after a stretch with no page connected and nothing
   * running. The command layer waits on this as well as on Ctrl+C, because a session that ends
   * without it would otherwise just stop existing — no goodbye in the terminal, no telemetry.
   */
  whenClosed: Promise<'idle' | 'explicit'>;
  /** Answers a request that arrived on another wizard's `port`, after that wizard handed its page over to this one. */
  handle: (request: IncomingMessage, response: ServerResponse, port: number) => void;
};

/**
 * How long to wait after a change before telling pages to reload.
 *
 * A bundler writes several files per build, and reloading on the first one lands the browser on a
 * half-written bundle. Waiting for the writes to stop costs a moment and avoids a class of confusing
 * failure that looks like a bug in the page.
 */
const RELOAD_DEBOUNCE_MS = 150;

export const startWizardServer = async ({
  initialState,
  hooks,
  idleTimeoutMs = 30 * 60_000,
  staticRoot,
  watchStatic = false,
  configSchemaPath
}: {
  initialState: WizardState;
  hooks: WizardServerHooks;
  idleTimeoutMs?: number;
  /** Reload connected pages when the bundle changes. For working on the wizard itself. */
  watchStatic?: boolean;
  /**
   * The Stacktape config JSON schema, served at `/config-schema.json` for the page's YAML editor (hover docs,
   * completion, validation). Same-origin, so the strict CSP needs no change. Omitted, the editor works without them.
   */
  configSchemaPath?: string;
  /**
   * Directory holding the built wizard bundle.
   *
   * Omitted in tests, which exercise the API without needing a build to exist.
   */
  staticRoot?: string;
}): Promise<WizardServer> => {
  const secrets: SessionSecrets = createSessionSecrets();
  let handshakeSpent = false;
  let revision = 0;
  let state: WizardState = { ...initialState, revision: (revision += 1) };
  const streams = new Set<ServerResponse>();
  const failedActions = new Set<string>();
  let pageCrashes = 0;

  /**
   * The wizard of the app folder the page went on to. It answers everything from then on, under its own secrets, so
   * the page keeps its address (which over SSH is the only one that is forwarded).
   */
  let successor: WizardServer | undefined;

  let idleTimer: NodeJS.Timeout | undefined;
  let server: Server;
  /** Every open connection, so shutting down does not depend on the browser losing interest first. */
  const sockets = new Set<Socket>();

  let closeReason: 'idle' | 'explicit' = 'explicit';
  let closing: Promise<void> | undefined;
  let resolveWhenClosed: (reason: 'idle' | 'explicit') => void = () => {};
  const whenClosed = new Promise<'idle' | 'explicit'>((resolveClosed) => {
    resolveWhenClosed = resolveClosed;
  });

  /**
   * Whether closing now would take something away from someone.
   *
   * A connected page counts even when nothing is happening — an open tab is a user, and the events
   * feed it holds open makes no HTTP requests, so the idle timer never hears from it. So does work
   * in flight with nobody watching: a database deploy runs longer than any idle timeout, and the
   * page may well have been closed to be reopened later.
   */
  const inUse = (): boolean =>
    successor !== undefined ||
    streams.size > 0 ||
    state.phase === 'analysing' ||
    state.deployment?.status === 'running' ||
    state.deployment?.status === 'repairing';

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (inUse()) {
        resetIdleTimer();
        return;
      }
      closeReason = 'idle';
      void close();
    }, idleTimeoutMs);
    idleTimer.unref?.();
  };

  const doClose = async (): Promise<void> => {
    if (idleTimer) clearTimeout(idleTimer);
    if (reloadTimer) clearTimeout(reloadTimer);
    watcher?.close();
    // The goodbye tells an open page that nothing more will come, so it does not have to guess from a dead connection.
    for (const stream of streams) stream.end('event: closed\ndata: {}\n\n');
    streams.clear();
    // `server.close()` stops accepting and then waits for every open connection — and a browser
    // holds its keep-alive socket open long after the last request. Without destroying them the CLI
    // would sit there after the user pressed Ctrl+C, waiting for a page that has nothing left to say.
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    resolveWhenClosed(closeReason);
  };

  // Idempotent, because both ends of the lifecycle can reach for it: the idle timer closes and then
  // the command layer, told the server is gone, closes again on its way out.
  const close = (): Promise<void> => (closing ??= doClose());

  // Every state the page can see leaves through here, and every one of them is numbered. Serving an
  // unnumbered state anywhere would give the page something it cannot order against the rest.
  const publish = (next: WizardState) => {
    for (const action of failedInState(next)) failedActions.add(action);
    state = { ...next, revision: (revision += 1) };
    const payload = `data: ${JSON.stringify(state)}\n\n`;
    for (const stream of streams) stream.write(payload);
  };

  // A *named* event, so a page can tell "reload yourself" from "here is new state" without having to
  // inspect the payload. Unnamed messages stay the state channel the client already listens to.
  const publishReload = () => {
    for (const stream of streams) stream.write('event: reload\ndata: {}\n\n');
  };

  let watcher: FSWatcher | undefined;
  let reloadTimer: NodeJS.Timeout | undefined;
  if (watchStatic && staticRoot !== undefined) {
    try {
      watcher = watch(staticRoot, { recursive: true }, () => {
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(publishReload, RELOAD_DEBOUNCE_MS);
        reloadTimer.unref?.();
      });
    } catch {
      // Watching is a convenience for whoever is working on the wizard. A platform that will not do
      // recursive watches costs them live reload, never the session.
    }
  }

  const authorised = (request: IncomingMessage): boolean => {
    const cookie = readCookie(request.headers.cookie ?? null, 'stacktape_init');
    return cookie !== undefined && secretsMatch(cookie, secrets.sessionToken);
  };

  const handle: WizardServer['handle'] = (request, response, port) => {
    if (successor !== undefined) {
      successor.handle(request, response, port);
      return;
    }
    resetIdleTimer();

    void (async () => {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
      // Arrives from the Console, so it is a cross-site navigation without the session cookie. The random `state` in it
      // is what proves that it belongs to a sign-in started here.
      if (url.pathname === SIGN_IN_RETURN_PATH && request.method === 'GET') {
        if (!isOwnHost(request.headers.host ?? null, port)) {
          json(response, 403, { error: 'This request did not come from the wizard.' });
          return;
        }
        const isExpected = hooks.onSignInReturn?.(url.searchParams) ?? false;
        response.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Security-Policy': SIGN_IN_RETURN_PAGE_POLICY,
          'Content-Type': HTML_CONTENT_TYPE
        });
        response.end(signInReturnPage({ isExpected }));
        return;
      }

      const isNavigation = request.method === 'GET' && request.headers.accept?.includes('text/html') === true;

      if (
        !isSameOrigin({
          origin: request.headers.origin ?? null,
          host: request.headers.host ?? null,
          port,
          secFetchSite: request.headers['sec-fetch-site']?.toString() ?? null,
          isNavigation
        })
      ) {
        json(response, 403, { error: 'This request did not come from the wizard.' });
        return;
      }

      // Every action is a POST and answers a failure with a status, so this one place sees them all. 403 and 404 are
      // requests the wizard did not take.
      const action = request.method === 'POST' ? /^\/api\/([a-z-]+)/.exec(url.pathname)?.[1] : undefined;
      if (action !== undefined && action !== 'handshake' && action !== 'page-crash') {
        response.once('finish', () => {
          if (response.statusCode >= 400 && ![401, 403, 404].includes(response.statusCode)) failedActions.add(action);
        });
      }

      // The handshake: the page arrives with the one-time token, spends it, and receives a cookie
      // plus the CSRF token it must echo from then on.
      if (url.pathname === '/api/handshake' && request.method === 'POST') {
        const token = url.searchParams.get('token') ?? '';
        if (handshakeSpent || !secretsMatch(token, secrets.handshakeToken)) {
          json(response, 401, { error: 'This link has already been used. Start the wizard again.' });
          return;
        }
        handshakeSpent = true;
        json(
          response,
          200,
          { csrfToken: secrets.csrfToken, state },
          { 'Set-Cookie': sessionCookie(secrets.sessionToken) }
        );
        return;
      }

      // Served BEFORE the authorisation gate, and it has to be: the page cannot present a session
      // cookie until it has loaded and run the handshake, so gating the bundle on the cookie means
      // the browser gets "Not authorised" instead of the wizard. The bundle is our own compiled UI,
      // byte-identical for every user and every run — the session data behind the gate below is what
      // actually needs protecting. Restricted to GET and to non-/api/ paths so no API route can ever
      // be shadowed by a file that happens to share its name.
      // The config schema is public product data, the same file the CLI release ships beside its binary.
      if (configSchemaPath !== undefined && request.method === 'GET' && url.pathname === '/config-schema.json') {
        try {
          const body = await readFile(configSchemaPath);
          response.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': JSON_CONTENT_TYPE });
          response.end(body);
        } catch {
          json(response, 404, { error: 'The configuration schema is not available.' });
        }
        return;
      }

      if (staticRoot !== undefined && request.method === 'GET' && !url.pathname.startsWith('/api/')) {
        // Normalised and confined to the bundle directory. The bundle is ours, but the path in the
        // request is not, and `/assets/../../..` is the oldest trick there is.
        const requested = url.pathname === '/' ? 'index.html' : normalize(url.pathname).replace(/^[\/]+/, '');
        if (!requested.split(/[\/]/).includes('..')) {
          try {
            const body = await readInterfaceFile(join(staticRoot, requested));
            response.writeHead(200, {
              ...SECURITY_HEADERS,
              'Content-Type': CONTENT_TYPES[extname(requested).toLowerCase()] ?? 'application/octet-stream'
            });
            response.end(body);
            return;
          } catch {
            // Falls through: a single-page app asked for a route, not a file.
          }
        }
        try {
          const shell = await readFile(join(staticRoot, 'index.html'));
          response.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': HTML_CONTENT_TYPE });
          response.end(shell);
          return;
        } catch {
          // No bundle built. Falls through to the 404 below, which is the honest answer.
        }
      }

      if (!authorised(request)) {
        json(response, 401, {
          error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
        });
        return;
      }

      if (url.pathname === '/api/state' && request.method === 'GET') {
        json(response, 200, state);
        return;
      }

      // Resuming an established session. The handshake token is single-use, so a page reload — which
      // is an entirely ordinary thing to do — has no token to present and must be able to continue
      // on the cookie alone. Without this, opening the wizard and pressing F5 ends the session.
      // Repository content: same cookie as every route, and the CSRF token as well, although it only reads. Which files
      // it may return is decided by `file-view.ts`, not by what the request asks for.
      if (url.pathname === '/api/file' && request.method === 'GET' && hooks.onFile !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        const path = url.searchParams.get('path');
        if (path === null || path.length === 0 || path.length > 1024) {
          json(response, 400, { error: 'Expected a file path.' });
          return;
        }
        json(response, 200, await hooks.onFile(path));
        return;
      }

      // The repository's file names: same cookie and CSRF token as the file route. The session decides what is listed.
      if (url.pathname === '/api/tree' && request.method === 'GET' && hooks.onTree !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        json(response, 200, await hooks.onTree());
        return;
      }

      // Secret values from the project's `.env`: same cookie and CSRF token as the file route, and never logged. The
      // session decides which variables, not the request.
      if (
        url.pathname === '/api/environment-values' &&
        request.method === 'GET' &&
        hooks.onEnvironmentValues !== undefined
      ) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        json(response, 200, await hooks.onEnvironmentValues());
        return;
      }

      if (url.pathname === '/api/session' && request.method === 'GET') {
        json(response, 200, { csrfToken: secrets.csrfToken, state });
        return;
      }

      if (url.pathname === '/api/events' && request.method === 'GET') {
        response.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/event-stream; charset=utf-8',
          Connection: 'keep-alive'
        });
        // The current state immediately, so a page that connects late is never blank.
        response.write(`data: ${JSON.stringify(state)}\n\n`);
        streams.add(response);
        request.on('close', () => streams.delete(response));
        return;
      }

      // The page reports its own crash. It is answered whatever becomes of the report: a page that just broke has
      // nothing to do about that.
      if (url.pathname === '/api/page-crash' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, { error: 'This request did not come from the wizard.' });
          return;
        }
        const crash = parsePageCrash(await readBody(request).then(JSON.parse, () => undefined));
        if (crash !== undefined) {
          pageCrashes += 1;
          if (pageCrashes <= MAX_REPORTED_CRASHES) hooks.onPageCrash?.(crash);
        }
        json(response, 200, {});
        return;
      }

      // Starting the analysis is a mutation like any other: same cookie, same CSRF token. It is also
      // the one request that spends the user's agent subscription, which is exactly why it is a
      // request at all rather than something that happened before they saw the screen.
      if (url.pathname === '/api/start' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          if (typeof body.agentId !== 'string' || typeof body.modelId !== 'string') {
            json(response, 400, { error: 'Expected an agentId and a modelId.' });
            return;
          }
          // Also a closed vocabulary: the mode names a sizing profile, so an unknown one is a
          // rejected request rather than a new kind of infrastructure.
          if (
            body.mode !== undefined &&
            body.mode !== 'low-cost' &&
            body.mode !== 'standard' &&
            body.mode !== 'production'
          ) {
            json(response, 400, { error: 'That is not one of the infrastructure modes.' });
            return;
          }
          await hooks.onStart({
            agentId: body.agentId,
            modelId: body.modelId,
            ...(body.mode === undefined ? {} : { mode: body.mode as 'low-cost' | 'standard' | 'production' }),
            ...(body.again === true ? { again: true } : {})
          });
          // Whatever the hook published, which may already be further along than "started".
          json(response, 200, state);
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      if (url.pathname === '/api/mode' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          // The same closed vocabulary as /api/start: a mode names a sizing profile, so an unknown
          // one is a rejected request rather than a new kind of infrastructure.
          if (body.mode !== 'low-cost' && body.mode !== 'standard' && body.mode !== 'production') {
            json(response, 400, { error: 'That is not one of the infrastructure modes.' });
            return;
          }
          json(response, 200, await hooks.onMode(body.mode));
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      if (url.pathname === '/api/preferences' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body: unknown = JSON.parse(await readBody(request));
          if (!isDeploymentPreferenceChange(body)) {
            json(response, 400, { error: 'That is not a supported infrastructure preference.' });
            return;
          }
          json(response, 200, await hooks.onPreference(body));
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      if (url.pathname === '/api/setting' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body: unknown = JSON.parse(await readBody(request));
          // Only the shape here; whether the resource offers that setting and value is the session's to check.
          if (!isSettingChange(body)) {
            json(response, 400, { error: 'That is not a resource setting.' });
            return;
          }
          json(response, 200, hooks.onSetting === undefined ? state : await hooks.onSetting(body));
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      if (url.pathname === '/api/stop-analysis' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        json(response, 200, await hooks.onStopAnalysis());
        return;
      }

      if (url.pathname === '/api/open-folder' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          // Only a folder this server offered itself, so no request can point the CLI at another place on the disk.
          if (
            hooks.onOpenFolder === undefined ||
            typeof body.folder !== 'string' ||
            !(state.nearbyApps ?? []).includes(body.folder)
          ) {
            json(response, 400, { error: 'That folder is not one of the apps found here.' });
            return;
          }
          successor = await hooks.onOpenFolder(body.folder);
          // The page loads again with the folder's own one-time token, from the address it already has.
          json(response, 200, { hash: new URL(successor.url).hash });
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      if (url.pathname === '/api/recheck' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          json(response, 200, await hooks.onRecheck());
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      if (url.pathname === '/api/region' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          if (typeof body.region !== 'string' || !/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(body.region)) {
            json(response, 400, { error: 'That is not an AWS region.' });
            return;
          }
          json(response, 200, hooks.onRegion === undefined ? state : await hooks.onRegion(body.region));
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      // Signing in to Stacktape from the page. One prefix for every step, so the CSRF gate cannot be
      // forgotten on one of them; the route names the step and the body is read against that step's
      // exact shape. A password or an emailed code may arrive here; it goes to the sign-in flow and
      // nowhere else, so a body that does not parse is refused without saying what was in it.
      if (url.pathname.startsWith('/api/sign-in/') && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const text = await readBody(request);
          const body = ((): unknown => {
            try {
              return text.trim() === '' ? {} : JSON.parse(text);
            } catch {
              return undefined;
            }
          })();
          const signInAction =
            body === undefined ? undefined : parseSignInAction(url.pathname.slice('/api/sign-in/'.length), body);
          if (signInAction === undefined) {
            json(response, 400, {
              error: "Couldn't start sign-in. Reload the page and try again."
            });
            return;
          }
          await hooks.onSignIn(
            signInAction.kind === 'start' && signInAction.window !== undefined
              ? {
                  ...signInAction,
                  window: { ...signInAction.window, returnAddress: signInReturnAddress(request, port) }
                }
              : signInAction
          );
          json(response, 200, state);
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      // Writing to the user's repository. Same gate as everything else that changes something, and
      // the format is checked here rather than trusted, because it decides a filename.
      if (url.pathname === '/api/write' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          if (body.format !== 'yaml' && body.format !== 'typescript') {
            json(response, 400, { error: 'Expected a format of yaml or typescript.' });
            return;
          }
          await hooks.onWrite(body.format);
          json(response, 200, state);
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      // The only request in this server that spends money. Same CSRF gate as the rest; the stage and
      // region are validated by shape here and by the CLI itself when it runs.
      if (url.pathname === '/api/deploy' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          // Both end up on a command line, so both are checked against the shapes AWS and Stacktape
          // accept rather than passed through as free text.
          if (
            typeof body.stage !== 'string' ||
            !/^[a-z0-9-]{1,12}$/.test(body.stage) ||
            typeof body.region !== 'string' ||
            !/^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(body.region)
          ) {
            json(response, 400, {
              error:
                "Couldn't start the deploy. Pick a region and a stage of 1 to 12 lowercase letters, digits, or dashes."
            });
            return;
          }
          const expected = isRecord(body.expected) ? body.expected : undefined;
          if (
            expected === undefined ||
            (expected.kind !== 'check' && expected.kind !== 'create' && expected.kind !== 'update')
          ) {
            json(response, 400, {
              error:
                "Couldn't start the deploy because this page is out of date. Reload the page and click Deploy again."
            });
            return;
          }
          let confirmedExpected: { kind: 'check' | 'create' } | { kind: 'update'; stackId: string };
          if (expected.kind === 'update') {
            if (
              typeof expected.stackId !== 'string' ||
              expected.stackId.length < 1 ||
              expected.stackId.length > 2_048
            ) {
              json(response, 400, {
                error: "Couldn't start the deploy because this page is out of date. Reload the page and try again."
              });
              return;
            }
            confirmedExpected = { kind: 'update', stackId: expected.stackId };
          } else {
            confirmedExpected = { kind: expected.kind };
          }
          await hooks.onDeploy({
            stage: body.stage,
            region: body.region,
            expected: confirmedExpected,
            // Only an explicit yes connects anything.
            connectAwsAccount: body.connectAwsAccount === true
          });
          json(response, 200, state);
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      // Writes a pipeline file into the repository. Same gate, same shape checks as the deploy it
      // will eventually run.
      if (url.pathname === '/api/pipeline' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          if (
            typeof body.stage !== 'string' ||
            !/^[a-z0-9-]{1,12}$/.test(body.stage) ||
            typeof body.region !== 'string' ||
            !/^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(body.region)
          ) {
            json(response, 400, {
              error: "Couldn't continue. Use a stage up to 12 lowercase characters and an AWS region."
            });
            return;
          }
          await hooks.onPipeline({ stage: body.stage, region: body.region });
          json(response, 200, state);
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      // Changes the coding agent's user-level configuration. No body: the agent is the one picked on the Start step,
      // which the page names on the button.
      if (url.pathname === '/api/coding-agent-setup' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          await hooks.onCodingAgentSetup();
          json(response, 200, state);
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      // The page shows its sign-up box. The screen is in the path; there is no body.
      if (url.pathname.startsWith('/api/account-box/') && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        const screen = url.pathname.slice('/api/account-box/'.length);
        if (screen !== 'deploy' && screen !== 'deploy_failed') {
          json(response, 404, { error: 'Not found.' });
          return;
        }
        hooks.onAccountBoxShown?.(screen);
        json(response, 200, state);
        return;
      }

      // Accepts the Console offer. There is no body.
      if (url.pathname === '/api/console-connection/connect' && request.method === 'POST') {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          await hooks.onConnectConsole(signInReturnAddress(request, port));
          json(response, 200, state);
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      // The four requests below carry what the user typed: a configuration, a secret value, AWS keys. Each is
      // shape-checked here, and none of it is echoed in an error or written to a log.
      if (url.pathname === '/api/config-text' && request.method === 'POST' && hooks.onConfigText !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request, 512 * 1024);
          const edit: { typescript: string } | { yaml: string } | { format: 'yaml' | 'typescript' } | null | undefined =
            typeof body.typescript === 'string'
              ? { typescript: body.typescript }
              : typeof body.yaml === 'string'
                ? { yaml: body.yaml }
                : body.format === 'yaml' || body.format === 'typescript'
                  ? { format: body.format as 'yaml' | 'typescript' }
                  : body.yaml === null
                    ? null
                    : undefined;
          const text =
            edit === null || edit === undefined || 'format' in edit ? '' : 'yaml' in edit ? edit.yaml : edit.typescript;
          if (edit === undefined || text.length > 256 * 1024) {
            json(response, 400, { error: 'Expected the configuration text, or null.' });
            return;
          }
          json(response, 200, await hooks.onConfigText(edit));
        } catch {
          json(response, 400, { error: "Couldn't complete that action. Reload the page." });
        }
        return;
      }

      // The compiled template: same cookie and CSRF token as the file route. It only reads, and compiling can take a
      // second, so the page asks for it when it shows it rather than with every state.
      if (url.pathname === '/api/template' && request.method === 'GET' && hooks.onTemplate !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        json(response, 200, await hooks.onTemplate());
        return;
      }

      if (url.pathname === '/api/secret' && request.method === 'POST' && hooks.onSecret !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          if (
            typeof body.name !== 'string' ||
            !/^[A-Za-z0-9_./+=@-]{1,256}$/.test(body.name) ||
            typeof body.value !== 'string' ||
            body.value.length === 0 ||
            body.value.length > 32 * 1024
          ) {
            json(response, 400, { error: "Couldn't save the secret. Enter a name and a value up to 32 KB." });
            return;
          }
          json(
            response,
            200,
            await hooks.onSecret({ name: body.name, value: body.value, replace: body.replace === true })
          );
        } catch {
          json(response, 400, { error: "Couldn't complete that action. Reload the page." });
        }
        return;
      }

      if (
        url.pathname === '/api/secrets/confirm' &&
        request.method === 'POST' &&
        hooks.onSecretsConfirmed !== undefined
      ) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          json(response, 200, await hooks.onSecretsConfirmed(body.confirmed !== false));
        } catch {
          json(response, 400, { error: "Couldn't complete that action. Reload the page." });
        }
        return;
      }

      if (url.pathname === '/api/secrets/check' && request.method === 'POST' && hooks.onSecretsCheck !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        json(response, 200, await hooks.onSecretsCheck());
        return;
      }

      const awsSignInAction = AWS_SIGN_IN_ACTIONS.find((step) => url.pathname === `/api/aws-sign-in/${step}`);
      if (awsSignInAction !== undefined && request.method === 'POST' && hooks.onAwsSignIn !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        if (awsSignInAction === 'code') {
          try {
            const body = await readJsonFields(request);
            const code = typeof body.code === 'string' ? body.code.trim() : '';
            if (!/^[A-Za-z0-9+/=_-]{8,4096}$/.test(code)) {
              json(response, 400, { error: "That isn't the code AWS showed. Copy all of it." });
              return;
            }
            json(response, 200, await hooks.onAwsSignIn({ code }));
          } catch {
            json(response, 400, { error: "Couldn't complete that action. Reload the page." });
          }
          return;
        }
        // Which profile signs in, and where, is the session's to say; nothing from the browser reaches an argument list.
        json(response, 200, await hooks.onAwsSignIn(awsSignInAction));
        return;
      }

      if (
        url.pathname === '/api/pipeline-access' &&
        request.method === 'POST' &&
        hooks.onPipelineAccess !== undefined
      ) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          // What is created, and where, is the session's to say: the page only asks for it.
          json(response, 200, await hooks.onPipelineAccess({ newKey: body.newKey === true }));
        } catch {
          json(response, 400, { error: "Couldn't complete that action. Reload the page." });
        }
        return;
      }

      if (url.pathname === '/api/aws-sso' && request.method === 'POST' && hooks.onAwsSso !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          const text = (key: string, pattern: RegExp) =>
            typeof body[key] === 'string' && pattern.test(body[key]) ? body[key] : undefined;
          const startUrl = text('startUrl', /^[\x21-\x7e]{1,512}$/);
          const region = text('region', /^[a-z0-9-]{1,32}$/);
          const accountId = text('accountId', /^\d{12}$/);
          const roleName = text('roleName', /^[\w+=,.@-]{1,128}$/);
          const requested =
            body.action === 'cancel'
              ? ({ action: 'cancel' } as const)
              : body.action === 'start' && startUrl !== undefined && region !== undefined
                ? ({ action: 'start', startUrl, region } as const)
                : body.action === 'account' && accountId !== undefined
                  ? ({ action: 'account', accountId } as const)
                  : body.action === 'save' && accountId !== undefined && roleName !== undefined
                    ? ({ action: 'save', accountId, roleName } as const)
                    : undefined;
          if (requested === undefined) {
            json(response, 400, { error: "Couldn't use that. Check the start URL and the region." });
            return;
          }
          json(response, 200, await hooks.onAwsSso(requested));
        } catch {
          json(response, 400, { error: "Couldn't complete that action. Reload the page." });
        }
        return;
      }

      if (url.pathname === '/api/aws-keys' && request.method === 'POST' && hooks.onAwsKeys !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          if (
            typeof body.accessKeyId !== 'string' ||
            !/^[A-Z0-9]{16,128}$/.test(body.accessKeyId) ||
            typeof body.secretAccessKey !== 'string' ||
            !/^[A-Za-z0-9/+=]{16,128}$/.test(body.secretAccessKey)
          ) {
            json(response, 400, {
              error:
                "Couldn't save these AWS access keys. Enter a key ID starting with AKIA and a 40-character secret key."
            });
            return;
          }
          json(
            response,
            200,
            await hooks.onAwsKeys({ accessKeyId: body.accessKeyId, secretAccessKey: body.secretAccessKey })
          );
        } catch {
          json(response, 400, { error: "Couldn't complete that action. Reload the page." });
        }
        return;
      }

      if (url.pathname === '/api/aws-profile' && request.method === 'POST' && hooks.onAwsProfile !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          // Only a name the session listed is used; the shape check keeps anything else out of an argument list.
          if (typeof body.profile !== 'string' || !/^[A-Za-z0-9_.+=@-]{1,128}$/.test(body.profile)) {
            json(response, 400, { error: "Couldn't use that AWS profile. Pick another AWS profile from the list." });
            return;
          }
          json(response, 200, await hooks.onAwsProfile(body.profile));
        } catch {
          json(response, 400, { error: "Couldn't complete that action. Reload the page." });
        }
        return;
      }

      if (
        url.pathname === '/api/connected-account' &&
        request.method === 'POST' &&
        hooks.onConnectedAccount !== undefined
      ) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          // The session uses it only when it is a name it listed.
          if (typeof body.name !== 'string' || body.name === '') {
            json(response, 400, { error: "Couldn't use that AWS account. Pick another one from the list." });
            return;
          }
          json(response, 200, await hooks.onConnectedAccount(body.name));
        } catch {
          json(response, 400, { error: "Couldn't complete that action. Reload the page." });
        }
        return;
      }

      if (url.pathname === '/api/secret-dismiss' && request.method === 'POST' && hooks.onDismissSecret !== undefined) {
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          if (
            typeof body.name !== 'string' ||
            !/^[A-Za-z0-9_./+=@-]{1,256}$/.test(body.name) ||
            typeof body.dismissed !== 'boolean'
          ) {
            json(response, 400, { error: 'Expected a secret name and whether to remove it.' });
            return;
          }
          json(response, 200, await hooks.onDismissSecret({ name: body.name, dismissed: body.dismissed }));
        } catch {
          json(response, 400, { error: "Couldn't complete that action. Reload the page." });
        }
        return;
      }

      if (url.pathname === '/api/answer' && request.method === 'POST') {
        // A cookie alone would let any other page trigger this, so a mutation must also echo the
        // CSRF token, which only the wizard page ever received.
        if (!secretsMatch(request.headers['x-csrf-token']?.toString() ?? '', secrets.csrfToken)) {
          json(response, 403, {
            error: "Couldn't reach stacktape init because it restarted. Open the new link from your terminal."
          });
          return;
        }
        try {
          const body = await readJsonFields(request);
          if (typeof body.id !== 'string' || typeof body.value !== 'string') {
            json(response, 400, { error: 'Expected an id and a value.' });
            return;
          }
          publish(await hooks.onAnswer(body.id, body.value));
          json(response, 200, state);
        } catch (error) {
          json(response, 400, {
            error: error instanceof Error ? error.message : "Couldn't complete that action. Reload the page."
          });
        }
        return;
      }

      json(response, 404, { error: 'Not found.' });
    })().catch(() => {
      if (!response.headersSent)
        json(response, 500, { error: "Couldn't complete that. Reload the page or restart init." });
    });
  };

  server = createServer((request, response) => handle(request, response, portOf(server) ?? 0));

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolveListen) => {
    // Port 0 asks the OS for a free port; binding to 127.0.0.1 specifically keeps this off every
    // other interface, so it is unreachable from the network however the machine is configured.
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  resetIdleTimer();

  const port = portOf(server) ?? 0;
  return {
    port,
    publishReload,
    // The token rides in the fragment: fragments are never sent to a server, so it cannot leak
    // through a proxy log or a Referer header on the way in.
    url: `http://127.0.0.1:${port}/#token=${secrets.handshakeToken}`,
    publish,
    current: () => state,
    problems: () => ({ failedActions: [...failedActions].sort(), pageCrashes }),
    close,
    whenClosed,
    handle
  };
};
