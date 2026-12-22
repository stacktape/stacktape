/**
 * The wizard session: one run of the mission, watched from a browser.
 *
 * Nothing here asks the user anything. Composition decides every open question using its
 * recommended answer, and this layer's job is to show what was decided and let it be *changed* —
 * which is a different interaction with a different cost. A question stops someone; a decision they
 * can see and reverse does not.
 *
 * Changes are applied to *facts*, never to the configuration. Editing the output directly would put
 * the user's decision and the composer's reasoning out of step, so the next recomposition would
 * quietly undo it. Amending the input keeps one source of truth and keeps the configuration
 * explainable, which is the whole point of carrying provenance around.
 */

import { isDeepStrictEqual } from 'node:util';
import { isMap, isScalar, parse as parseYaml, parseDocument, YAMLParseError } from 'yaml';
import { composeConfig, type CompositionResult } from '@stacktape/config-inference/compose';
import versionJson from '@generated/db-engine-versions/versions.json' with { type: 'json' };
import { engineReleaseLines } from '@stacktape/config-inference/compose/engine-versions';
import {
  migrationRunnerOf,
  recommendedMigrationTiming,
  secretsToLeaveOut
} from '@stacktape/config-inference/compose/first-deploy';
import {
  applyWrites,
  settingsForResource,
  settingWrites,
  type ResourceSetting,
  type SettingChange,
  type SettingsContext,
  type SettingValue,
  type SettingWrite
} from '@stacktape/config-inference/compose/resource-settings';
import type { InfrastructureMode } from '@stacktape/config-inference/compose/modes';
import {
  hasSeparateSite,
  SLEEP_WHEN_UNUSED,
  STAGE_SLEEP_DECISION,
  STAGE_SLEEP_OPTIONS,
  stageSleepChoiceIn,
  type StageSleepChoice
} from '@stacktape/config-inference/compose/stage-sleep';
import {
  DEPLOYMENT_PREFERENCE_OPTIONS,
  type DeploymentPreferenceChange,
  type DeploymentPreferenceKey,
  type DeploymentPreferences
} from '@stacktape/config-inference/compose/preferences';
import type { ProjectFacts } from '@stacktape/config-inference/facts';
import type { AgentEvent } from '../agent/transport';
import type { GreenfieldResult } from '../missions/greenfield';
import { summariseFailure, type DeployFailure } from '../deploy/failure';
import type { JsonlEvent } from '@application-services/tui-manager/output/jsonl-types';
import { getStackName } from '@stacktape/naming/stacks';
import { SUPPORTED_AWS_REGIONS } from '@stacktape/config/aws-regions';
import type { AccountFreeRun } from '@application-services/global-state-manager/runner-credentials';
import type { ConnectedAwsAccount, StacktapeAccount } from '../deploy/stacktape-account';
import type { InitAccountEvent } from '../telemetry';
import { ANALYTICS_EVENTS, type InitAccountScreen } from '@stacktape/analytics/events';
import type { AwsSsoPrompt, SsoSetupAccount, SsoSetupSignInOutcome } from '../deploy/aws-sso';
import type { DeployTargetExpectation, DeployTargetObservation } from '../deploy/stack-expectation';
import { pipelineAccessPlan, type PipelineAccessOutcome, type PipelineAccessPlan } from '../cicd/pipeline-access';
import { SLEEP_SUGGESTION_MINIMUM_SAVING_USD } from '@domain-services/price-estimate/estimate';
import { DEFAULT_PRICING_REGION, estimateMonthlyCost, type PriceEstimate, type StageSleepPrice } from '../pricing';
import { renderTypeScript, renderYaml, yamlConfigToTypeScript } from '../write-config';
import { createWizardSignIn, type WizardSignInDependencies, type WizardSignInFlow } from './wizard-sign-in';
import { readSeenFile, seenFilePaths } from './file-view';
import type { PageCrash } from './page-crash';
import { readRepositoryTree, type RepositoryTree } from './repository-tree';
import { readEnvironmentValues } from './environment-values';
import { evaluateTypescriptConfig } from './typescript-config';
import {
  readTypescriptConfig,
  writeIntoTypescript,
  writeRegionIntoTypescript,
  writeStackSettingIntoTypescript
} from './typescript-edit';
import { configProblems, nothingToDeploy, plainYamlError, type ConfigProblem } from './config-check';
import { changedLines, mergeText } from './merge-text';
import type { TemplatePreviewRequest, TemplatePreviewResult } from '../template-preview/protocol';
import {
  requiredSecrets,
  requiredSecretUses,
  requiredSecretVariables
} from '@stacktape/config-inference/compose/required-secrets';
import {
  startWizardServer,
  type WizardAgentOption,
  type WizardAwsIdentity,
  type WizardAwsProfile,
  type WizardDeployment,
  type WizardPipelineAccess,
  type WizardServer,
  type WizardState,
  type WizardTemplatePreview
} from './wizard-server';
import {
  deployResourceList,
  foldDeployResource,
  pageRecord,
  recordDeployEvent,
  type DeployResource
} from './deploy-resources';

/** How often the page hears about a running deploy. Fast enough to feel live, slow enough to be cheap. */
const PROGRESS_PUBLISH_INTERVAL_MS = 200;

/**
 * How much of a deploy the state carries.
 *
 * A deploy of a large stack emits thousands of events; keeping every one would make each publish
 * larger than the last. These caps keep the tail — which is the part anyone watching is reading —
 * and the terminal still has the whole thing.
 */
const MAX_DEPLOY_EVENTS = 600;
const MAX_DEPLOY_LINES = 400;

/** How many of the files the scan opened the page gets by name. It shows them for a few seconds, and counts them all. */
const MAX_SCAN_FILES = 100;

/**
 * How many times a deploy may be attempted in total.
 *
 * Two repairs, three attempts. Past that the agent is guessing: if two goes at the same error have
 * not fixed it, a third is unlikely to, and the user is better served by the real error than by
 * another two minutes of watching.
 */
const MAX_DEPLOY_ATTEMPTS = 3;

/** Resource kinds that hold data. A repair that changes one is never deployed without the user. */
const DATA_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'relational-database',
  'mongo-db-atlas-cluster',
  'dynamo-db-table',
  'open-search-domain',
  'redis-cluster',
  'upstash-redis',
  'bucket',
  'efs-filesystem'
]);

/** How long a repaired deploy waits for AWS to clear the failed one: a database takes its time to delete. */
const REPAIR_TARGET_WAIT_MS = 20 * 60_000;

/**
 * What a look at the stack says about AWS undoing a failed attempt: still `working`, `done`, `failed`, or undefined
 * when it can't be told.
 */
const rollbackSeen = (
  observed: DeployTargetObservation | undefined,
  approved: DeployTargetExpectation
): 'working' | 'done' | 'failed' | undefined => {
  // Nothing could look, or something else is there now: what AWS did stays unknown.
  if (
    observed === undefined ||
    observed.accountId !== approved.accountId ||
    observed.stackName !== approved.stackName
  ) {
    return undefined;
  }
  if (observed.status === 'blocked' && observed.stackStatus?.endsWith('IN_PROGRESS') === true) return 'working';
  // A first deploy is gone. An update is back on the version from before.
  if (approved.expected === 'create') return observed.status === 'absent' ? 'done' : 'failed';
  if (observed.status === 'blocked') return 'failed';
  const isBack =
    observed.status === 'updateable' &&
    observed.stackId === approved.stackId &&
    observed.stackStatus === 'UPDATE_ROLLBACK_COMPLETE';
  return isBack ? 'done' : undefined;
};

/**
 * How long the deploy waits for the AWS account's connection before it goes on without one. Connecting usually takes a
 * minute or two; the deploy itself waits behind it.
 */
const CONNECT_BEFORE_DEPLOY_MS = 5 * 60_000;

/** Resource kinds whose typed `url` parameter is a public application entry point. */
const PUBLIC_URL_RESOURCE_TYPES: ReadonlySet<string> = new Set([
  'web-service',
  'nextjs-web',
  'nuxt-web',
  'sveltekit-web',
  'astro-web',
  'remix-web',
  'solid-start-web',
  'hosting-bucket',
  'http-api-gateway',
  'application-load-balancer'
]);

type ConfigEdit = NonNullable<WizardState['configEdit']>;

/** What one configuration compiled to, with the stage and region it was compiled for. */
type CompiledYaml = { result: TemplatePreviewResult; stage: string; region: string };

const SECRET_REFERENCE = /\$Secret\('([^'.]+)(?:\.[^']*)?'\)/g;

/**
 * The composition without the variables that read secrets the user removed on the Deploy step: every `environment`
 * entry whose value references one, wherever it sits (a resource, a container, a script). Nothing else changes, so the
 * same facts and decisions with the same removals always give the same file.
 */
export const withoutDismissedSecrets = (
  composition: CompositionResult,
  dismissed: ReadonlySet<string>
): CompositionResult => {
  if (dismissed.size === 0) return composition;
  const readsDismissed = (value: unknown): boolean =>
    typeof value === 'string' && [...value.matchAll(SECRET_REFERENCE)].some((match) => dismissed.has(match[1]!));
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (typeof node !== 'object' || node === null) return node;
    return Object.fromEntries(
      Object.entries(node).flatMap(([key, value]) => {
        if (key === 'environment' && Array.isArray(value)) {
          const kept = value.filter(
            (entry) =>
              !(typeof entry === 'object' && entry !== null && readsDismissed((entry as { value?: unknown }).value))
          );
          return kept.length === 0 ? [] : [[key, kept.map(strip)]];
        }
        if (key === 'environment' && typeof value === 'object' && value !== null) {
          const kept = Object.entries(value).filter(([, entry]) => !readsDismissed(entry));
          return kept.length === 0 ? [] : [[key, Object.fromEntries(kept)]];
        }
        return [[key, strip(value)]];
      })
    );
  };
  return { ...composition, config: strip(composition.config) as CompositionResult['config'] };
};

/** Which top-level resources differ between two compositions — added, removed, or rewritten. */
const changedResourceNames = (before: CompositionResult | undefined, after: CompositionResult): string[] => {
  const beforeResources: Record<string, unknown> = before?.config.resources ?? {};
  const afterResources: Record<string, unknown> = after.config.resources;
  const names = new Set([...Object.keys(beforeResources), ...Object.keys(afterResources)]);
  return [...names].filter((name) => JSON.stringify(beforeResources[name]) !== JSON.stringify(afterResources[name]));
};

export type WizardSession = {
  server: WizardServer;
  /** The current facts, after every answer applied so far. Undefined until the mission finishes. */
  currentFacts: () => ProjectFacts | undefined;
  close: () => Promise<void>;
};

/**
 * Serve one mission, recomposing whenever the user answers something.
 *
 * The wizard opens *before* anything is read. Reading a project spends the user's own agent
 * subscription and takes tens of seconds, so it starts when they press the button — not because a
 * command was typed. Until then the page sits on `ready`, showing what is about to happen and which
 * agent will do it.
 */
export const startWizardSession = async ({
  projectName,
  repositoryPath,
  repositoryRoot = repositoryPath,
  existingConfig,
  awsAccount,
  environmentAws,
  defaultAwsAccount,
  consoleUrl,
  cliCommand,
  hasPackageJson,
  agents = [],
  result,
  start,
  write,
  deploy,
  inspectDeployTarget,
  deployTargetPollMs = 10_000,
  repair,
  awsIdentity,
  awsProfiles,
  dockerAvailable,
  machineRegion,
  stacktapeAccount,
  onAccountEvent,
  signIn,
  connectConsole,
  gitHost,
  gitRepository,
  writePipeline,
  setUpPipelineAccess,
  codingAgentSetup,
  mode: initialMode,
  preferences: initialPreferences,
  timeline = [],
  staticRoot,
  watchStatic,
  configSchemaPath,
  setSecret,
  findSecrets,
  createAwsProfile,
  signInToAws,
  awsBrowserSignIn,
  awsSsoSetup,
  templatePreview,
  nearbyApps,
  nearbyAppKinds,
  openFolder,
  onPageCrash,
  estimateCost = estimateMonthlyCost
}: {
  /** Called when the page reports that it crashed. */
  onPageCrash?: (crash: PageCrash) => void;
  projectName: string;
  /** Shown on the first screen so the user can see exactly which directory will be read. */
  repositoryPath?: string;
  /**
   * Where the repository is on disk, for showing the page the files the analysis looked at. Defaults to
   * `repositoryPath`; a fixture shows one path and reads another. Absent, the page shows no file content.
   */
  repositoryRoot?: string;
  /** A configuration already in the repository. Never modified; the page names it before writing. */
  existingConfig?: string;
  /** The `--awsAccount` this run was started with: every command targets it, and the page offers no other. */
  awsAccount?: string;
  /**
   * The AWS credentials this machine's environment selects: access keys, or a profile in `AWS_PROFILE`. They come
   * before the accounts connected to Stacktape, as in `stacktape deploy`.
   */
  environmentAws?: 'keys' | 'profile';
  /** The connected account `stacktape defaults set` names. */
  defaultAwsAccount?: string;
  /** The Console the CLI talks to, without a trailing slash, for the page's Console links. */
  consoleUrl?: string;
  /** How a Stacktape command is typed on this machine, for the ones the page hands out. `stacktape` when absent. */
  cliCommand?: string;
  hasPackageJson?: boolean;
  /** Ways of reading the project, best first. Offered before anything runs. */
  agents?: WizardAgentOption[];
  /** A finished mission. Supplied instead of `start` when there is nothing left to run. */
  result?: GreenfieldResult;
  /**
   * Runs the mission for the choice the user made.
   *
   * Takes the progress callback rather than reaching for the session, which does not exist yet when
   * this is supplied.
   */
  start?: (
    choice: { agentId: string; modelId: string },
    onProgress: (entry: { kind: string; label: string }) => void,
    run: {
      /** Aborted when the user stops the analysis, or starts another. Whatever it answers then is ignored. */
      signal: AbortSignal;
      /** What the scan found by itself, while an agent still works on the rest. */
      onDraft: (draft: ProjectFacts) => void;
      /** The files the scan opened, once it is done and before an agent starts. */
      onScanned: (filesRead: readonly string[]) => void;
      /** The tokens the agent has used so far. Never called when it does not say. */
      onTokens: (total: number) => void;
    }
  ) => Promise<GreenfieldResult>;
  /**
   * Writes the composed configuration to the repository and reports where it landed.
   *
   * The session holds the composition — recomposed after every answer — so the writer is handed one
   * rather than fetching it: the file must be the configuration the user just looked at.
   */
  write?: (input: {
    composition: CompositionResult;
    format: 'yaml' | 'typescript';
    /** Region the file declares. The Deploy step then deploys there; changing it means editing the file. */
    region?: string;
    /** The user's hand-edited file in `format`, written as it is instead of rendering the composition. */
    contents?: string;
    /** The file this session wrote before, replaced rather than kept as the user's own configuration. */
    replaces?: string;
  }) => Promise<{ path: string; filename: string; existingPath?: string; region?: string }>;
  /**
   * Deploys the written configuration, reporting the CLI's own event stream as it goes.
   *
   * Resolves when the deploy has finished. The session keeps the page updated meanwhile through the
   * callbacks, so this promise is only how it learns the outcome.
   */
  deploy?: (input: {
    configFile: { path: string; filename: string };
    stage: string;
    region: string;
    /** The AWS profile the user picked on the page; absent for the one the CLI picks by itself. */
    profile?: string;
    /** The connected account this goes to, by its name in the Stacktape organization. */
    awsAccount?: string;
    /**
     * Keep whatever was created when this attempt fails.
     *
     * Only ever set on a retry, and only once the stack exists. Other attempts roll back, so a
     * failed first deploy removes its stack, which is what the wizard's consent check and recovery
     * screens expect. A failed *update* ends in `UPDATE_FAILED`, which is directly deployable, so
     * there the partial progress is real: the database that took eight minutes is still there for
     * the next attempt.
     */
    keepPartialProgress?: boolean;
    /** Consent bound to the account/name/region and, for an update, the exact existing StackId. */
    targetExpectation?: DeployTargetExpectation;
    /** Public resources whose deployed, typed `url` parameters should be shown after success. */
    urlResourceNames: string[];
    /** Read when each child process starts: set, it runs as without a Stacktape account (`accountFreeRun` below). */
    accountFreeRun?: () => AccountFreeRun | undefined;
    onEvent: (event: unknown) => void;
    onLine: (line: string) => void;
    onCommand: (commandLine: string) => void;
  }) => Promise<{ ok: boolean; code: string; message: string; urls?: Array<{ resourceName: string; url: string }> }>;
  /** How often the target is looked at again while AWS clears a failed attempt. */
  deployTargetPollMs?: number;
  /** Probe in a child that resolves the same connected account/profile as the deploy child. */
  inspectDeployTarget?: (input: {
    configFile: { path: string; filename: string };
    stage: string;
    region: string;
    /** The AWS profile the user picked on the page; absent for the one the CLI picks by itself. */
    profile?: string;
    awsAccount?: string;
    /** Set: look as without a Stacktape account, as the deploy will run. */
    accountFreeRun?: AccountFreeRun;
  }) => Promise<DeployTargetObservation | undefined>;
  /**
   * Asks the agent what we got wrong about the repository, given a failure.
   *
   * Absent when no agent is available, which turns the repair loop off rather than degrading it:
   * the probes cannot learn anything from a deploy error, so a repair without an agent would be a
   * second identical attempt.
   */
  repair?: (input: {
    facts: ProjectFacts;
    decisions: Record<string, string>;
    preferences: DeploymentPreferences;
    failure: DeployFailure;
    onProgress: (entry: { kind: string; label: string }) => void;
  }) => Promise<{ facts: ProjectFacts; composition: CompositionResult; changed: boolean }>;
  /**
   * Resolves who this machine is to AWS, with the profile the user picked on the page, or the one the CLI picks by
   * itself. Awaited lazily, so a slow answer never delays the page.
   */
  awsIdentity?: (input: { profile?: string }) => Promise<WizardAwsIdentity>;
  /** The AWS profiles on this machine, by name and how they sign in. Absent, the page cannot switch profiles. */
  awsProfiles?: () => Promise<WizardAwsProfile[]>;
  /** Whether Docker answers on this machine, for the release command an SSR site builds an image for. */
  dockerAvailable?: () => Promise<boolean>;
  /**
   * The region this machine's AWS setup names, resolved the way the CLI resolves it (`AWS_DEFAULT_REGION`,
   * `AWS_REGION`, the machine-wide Stacktape default, the AWS profile). The file declares it unless the user picks
   * another region or the identity check reports one.
   */
  machineRegion?: string;
  /**
   * Whether this machine is signed in to Stacktape. Both ways deploy: signed in with the AWS account connected, the
   * deploy is recorded in the Console and the page links there; otherwise it runs on local AWS credentials and the page
   * offers the Console.
   */
  stacktapeAccount?: () => Promise<StacktapeAccount>;
  /** Counts what happens around the page's sign-up box. Categories only. */
  onAccountEvent?: (event: InitAccountEvent) => void;
  /**
   * How to sign in to Stacktape without leaving the page.
   *
   * Absent when the caller cannot — the page then says to use `stacktape login` in a terminal, and
   * the recheck notices when that has been done.
   */
  signIn?: WizardSignInDependencies;
  /**
   * Connects the AWS account of this machine's credentials to the signed-in organization (`stacktape connect`), so its
   * stacks appear in the Console, before a deploy or after one that ran without it. Never redeploys. Absent when the session cannot; the
   * page then hands out the command.
   */
  connectConsole?: (input: { profile?: string; timeoutMs?: number }) => Promise<{ ok: boolean; detail: string }>;
  /** The git host this project pushes to, when it is one we generate a pipeline for. */
  gitHost?: 'github' | 'gitlab' | 'bitbucket';
  /** Its `owner/name` there, for instructions that name it. */
  gitRepository?: string;
  /** How much infrastructure to compose for. Chosen on the first screen, before anything is read. */
  mode?: InfrastructureMode;
  /** Explicit preference overrides used by non-browser callers or a restored wizard session. */
  preferences?: Partial<DeploymentPreferences>;
  /** Writes a deployment pipeline for that host, and reports what the user must set up on it. */
  writePipeline?: (input: {
    configFile: { filename: string };
    stage: string;
    region: string;
  }) => Promise<NonNullable<WizardState['pipeline']>>;
  /**
   * Creates the AWS identity the written pipeline deploys as, with the credentials the deploy uses: those of a profile,
   * or of the connected account `awsAccount`. Absent, the page names what to create instead.
   */
  setUpPipelineAccess?: (input: {
    plan: PipelineAccessPlan;
    stage: string;
    region: string;
    profile?: string;
    awsAccount?: string;
    newKey: boolean;
  }) => Promise<PipelineAccessOutcome>;
  /**
   * Connects a coding agent to Stacktape (`stacktape mcp:add` for one agent). Absent in sessions that cannot change
   * the user's agent configuration; the page then offers nothing.
   */
  codingAgentSetup?: {
    /** The agent's name and the terminal command for the same change, or undefined for an agent it cannot set up. */
    describe: (agentId: string) => { label: string; command: string } | undefined;
    setUp: (agentId: string) => Promise<{ ok: boolean; detail: string }>;
  };
  timeline?: Array<{ kind: string; label: string }>;
  /** Directory holding the built wizard bundle. */
  staticRoot?: string;
  /** Reload connected pages when that bundle changes. For working on the wizard itself. */
  watchStatic?: boolean;
  /** The Stacktape config JSON schema the page's YAML editor uses for hover docs, completion and validation. */
  configSchemaPath?: string;
  /**
   * Stores one secret in the user's AWS account the way `stacktape secret set` does. The value goes to that command
   * and nowhere else: not to the state, not to a log, not to Stacktape. Absent, the page shows the commands instead.
   */
  setSecret?: (input: {
    name: string;
    value: string;
    region: string;
    /** Replace the value of a secret that already exists. Otherwise one that exists is kept, and the answer says so. */
    replace: boolean;
    /** The AWS profile the user picked on the page; absent for the one the CLI picks by itself. */
    profile?: string;
    awsAccount?: string;
    /** Set: run as without a Stacktape account, as the deploy will. */
    accountFreeRun?: AccountFreeRun;
  }) => Promise<{ ok: boolean; detail: string; exists?: true }>;
  /**
   * Which of these secrets exist in the AWS account and region the deploy goes to. Undefined when that cannot be
   * said: credentials that may not list secrets. Absent, the page asks for every secret.
   */
  findSecrets?: (input: {
    names: string[];
    region: string;
    profile?: string;
    awsAccount?: string;
  }) => Promise<string[] | undefined>;
  /**
   * Signs in to AWS again with a profile that uses IAM Identity Center (SSO), through the browser. Absent, the page
   * offers only the check again.
   */
  signInToAws?: (input: { profile: string; onPrompt: (prompt: AwsSsoPrompt) => void }) => {
    finished: Promise<{ ok: boolean; detail: string }>;
    cancel: () => void;
    /** A browser sign-in whose browser is on another computer: the code the AWS page shows. */
    submitCode?: (code: string) => Promise<{ ok: true } | { ok: false; detail: string }>;
  };
  /**
   * Signs in for the first time on AWS's own sign-in page as a root or IAM user, in the region given, and saves the
   * profile that uses the sign-in. `needsCode`: the browser is on another computer, and the person pastes back the code
   * the AWS page shows (`submitCode`). Absent, the page does not offer it.
   */
  awsBrowserSignIn?: (input: { region: string; onPrompt: (prompt: { url: string; needsCode: boolean }) => void }) => {
    finished: Promise<
      | { ok: true; profile: string }
      | { ok: false; reason: 'denied' | 'timeout' | 'permission' | 'cancelled' | 'other'; detail: string }
    >;
    cancel: () => void;
    submitCode: (code: string) => Promise<{ ok: true } | { ok: false; detail: string }>;
  };
  /**
   * Sets up a profile that signs in through a company's IAM Identity Center, from the page: the start URL and region,
   * the browser sign-in, then the account and the role. Absent, the page does not offer it.
   */
  awsSsoSetup?: {
    signIn: (input: { startUrl: string; region: string; onPrompt: (prompt: AwsSsoPrompt) => void }) => {
      finished: Promise<SsoSetupSignInOutcome>;
      cancel: () => void;
    };
    roles: (input: { startUrl: string; region: string; accountId: string }) => Promise<string[]>;
    /** Writes the profile and says its name. */
    save: (input: { startUrl: string; region: string; account: SsoSetupAccount; roleName: string }) => Promise<string>;
  };
  /**
   * Saves pasted AWS access keys as a profile on this machine, like `stacktape aws-profile:create`, and says which
   * profile it wrote. The identity is checked again afterwards. Absent, the page explains the terminal way only.
   */
  createAwsProfile?: (input: {
    accessKeyId: string;
    secretAccessKey: string;
  }) => Promise<{ ok: boolean; detail: string; profile?: string }>;
  /**
   * Compiles the CloudFormation template for a configuration without AWS (`template-preview/compile.ts`), for the
   * page's read-only template view. Absent, the page offers no template.
   */
  templatePreview?: (request: TemplatePreviewRequest) => Promise<TemplatePreviewResult>;
  /** Folders below the project that look like apps of their own, offered when the analysis finds nothing to run. */
  nearbyApps?: string[];
  /** What each nearby folder is written in, by folder, when its marker files say ("Node.js", "Go"). */
  nearbyAppKinds?: Record<string, string>;
  /** Starts the wizard of one of `nearbyApps`. */
  openFolder?: (folder: string) => Promise<WizardServer>;
  /** Prices a rendered configuration. Tests replace it. */
  estimateCost?: typeof estimateMonthlyCost;
}): Promise<WizardSession> => {
  let facts = result?.facts;
  let composition = result?.composition;
  /** The composition before the resource settings changed on the page were applied to it. */
  let untweaked = composition;
  /**
   * Resource settings changed on the page, by resource and setting, in the order they were made. Applied on top of
   * every recomposition, so changing a decision or a preference never undoes a size someone picked.
   */
  const tweaks = new Map<string, Map<string, SettingValue>>();
  /** Secrets the user removed from the configuration on the Deploy step, by name. */
  const dismissedSecrets = new Set<string>();
  /** The variable each secret the configuration reads (or read, before it was left out) reaches the app as. */
  const secretVariables = new Map<string, string>();
  /**
   * The composition without the secrets the user removed, and with every setting changed on the page applied, in order.
   * A setting that no longer applies is skipped.
   */
  const withTweaks = (composed: CompositionResult): CompositionResult => {
    const next = withoutDismissedSecrets(composed, dismissedSecrets);
    if (tweaks.size === 0) return next;
    const resources = { ...next.config.resources };
    for (const [name, settings] of tweaks) {
      const composedResource = resources[name];
      if (composedResource === undefined) continue;
      // A copy, so the settings never change the composition they were applied to.
      const resource = { ...composedResource };
      for (const [setting, value] of settings) {
        const outcome = settingWrites(resource, { setting, value }, SETTINGS_CONTEXT);
        if ('writes' in outcome) resource.properties = applyWrites(resource.properties, outcome.writes);
      }
      resources[name] = resource;
    }
    return { ...next, config: { ...next.config, resources } };
  };
  /**
   * The configuration as edited by hand. While set, it is the file that is written and deployed. A TypeScript edit
   * carries the text and, as `yaml`, the configuration it evaluated to last.
   */
  let configEdit: ConfigEdit | undefined;
  /** Counts edits, so an evaluation that finishes after a newer edit arrived is dropped. */
  let configEditCount = 0;
  /** The check of the edit on screen, which saving it waits for. */
  let editCheck: Promise<void> = Promise.resolve();
  /** Changes made to an edited file outside its text, one after another: each starts from the last one's result. */
  let editTurns: Promise<unknown> = Promise.resolve();
  /** Compiled templates by what they were compiled from, newest last: the page asks again after every change. */
  const templates = new Map<string, Promise<CompiledYaml>>();
  /** What the page shows and prices beside the text: an edited file while it works, otherwise the last that did. */
  const workingText = (): string | undefined =>
    configEdit === undefined ? configText?.yaml : (configEdit.workingYaml ?? configEdit.yaml);
  /** Secrets that exist where the deploy goes: found there, or saved from the page. The values are never kept. */
  const secretsSet = new Set<string>();
  let secretsConfirmed = false;
  /** What AWS said about each secret that could not be saved, by name. */
  const secretFailures = new Map<string, string>();
  let secretLookup: NonNullable<WizardState['secrets']>['lookup'];
  /** The account, region and names the last lookup was for, so the same question is not asked twice. */
  let secretLookupKey: string | undefined;
  /** The file this session last wrote, which a later save replaces. */
  let ownFile: string | undefined;
  let awsKeys: WizardState['awsKeys'];
  let awsSignIn: WizardState['awsSignIn'];
  /** Stops the AWS sign-in still running, if any. */
  let cancelAwsSignIn: (() => void) | undefined;
  /** Takes the code the AWS page showed, for a browser sign-in whose browser is on another computer. */
  let submitAwsSignInCode: ((code: string) => Promise<{ ok: true } | { ok: false; detail: string }>) | undefined;
  /** Counts sign-ins, so what an earlier one still says is ignored. */
  let awsSignInAttempt = 0;
  const stopAwsSignIn = (): void => {
    awsSignInAttempt += 1;
    cancelAwsSignIn?.();
    cancelAwsSignIn = undefined;
    submitAwsSignInCode = undefined;
  };
  let awsSso: WizardState['awsSso'];
  /** Counts company sign-ins, so what an earlier one still says is ignored, and stops the one running. */
  let awsSsoAttempt = 0;
  let cancelAwsSso: (() => void) | undefined;
  const stopAwsSso = (): void => {
    awsSsoAttempt += 1;
    cancelAwsSso?.();
    cancelAwsSso = undefined;
  };
  /** The roles the company sign-in has in the account picked, for the role select. */
  const loadSsoRoles = async (attempt: number, accountId: string): Promise<void> => {
    if (awsSsoSetup === undefined || awsSso === undefined) return;
    const { startUrl, region } = awsSso;
    const roles = await awsSsoSetup.roles({ startUrl, region, accountId }).then(
      (names) => ({ names }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) })
    );
    if (attempt !== awsSsoAttempt || awsSso?.step !== 'choosing' || awsSso.accountId !== accountId) return;
    awsSso =
      'error' in roles
        ? {
            ...awsSso,
            problem: { field: 'account', detail: `Couldn't list your roles in this account: ${roles.error}` }
          }
        : roles.names.length === 0
          ? {
              ...awsSso,
              roles: [],
              problem: { field: 'account', detail: 'You have no role in this account. Choose another one.' }
            }
          : { ...awsSso, roles: roles.names };
    publish(buildState());
  };
  let price: PriceEstimate | undefined;
  /** The last price request came back empty, so the page says so instead of waiting for it. */
  let priceUnavailable = false;
  /** What sleeping would change, as last priced: kept while a new price is on its way, so the choice stays in place. */
  let sleepPrice: StageSleepPrice | undefined;
  /** The configuration as text, exactly as writing it would produce. Shown on the Review step. */
  let configText: { yaml: string; typescript?: string } | undefined =
    composition === undefined ? undefined : { yaml: renderYaml(composition) };

  /**
   * Fetch the price for whatever is composed now, and publish it when it arrives.
   *
   * Deliberately not awaited by its callers. The review screen renders from the composition, which
   * exists already; the price appears a moment later. A caller that awaited this would make every
   * decision change wait on a network round trip.
   */
  const repriceInBackground = (): void => {
    const current = composition;
    if (current === undefined) return;
    // Quoted where the file deploys.
    const region = declaredRegion();
    const source = workingText();
    price = undefined;
    priceUnavailable = false;
    // The edited text is what deploys, so it is what gets priced, with each setting's options written into it.
    const estimate =
      configEdit === undefined || source === undefined
        ? priceWithOptions(current, region)
        : priceEditWithOptions(source, region);
    // A composition or estimate that throws leaves the page without a price, never an unhandled rejection.
    void estimate
      .catch(() => undefined)
      .then((answer) => {
        // Another recomposition, edit or region may have come in while this was in flight. Its own call publishes.
        if (composition !== current || workingText() !== source || declaredRegion() !== region) return;
        price = answer;
        sleepPrice = answer?.sleep;
        priceUnavailable = answer === undefined;
        publish(buildState());
      })
      .catch(() => {
        // Nothing to publish to (the page went away); the next recomposition publishes again.
      });
  };

  /** Estimates by region and file: a setting changed back, or an option priced before, costs no second request. */
  const estimates = new Map<string, Promise<PriceEstimate | undefined>>();
  const estimateOnce = (yaml: string, region: string | undefined): Promise<PriceEstimate | undefined> => {
    const key = `${region ?? ''}\n${yaml}`;
    let estimate = estimates.get(key);
    if (estimate === undefined) {
      // A long session prices many files; the oldest are the least likely to come back.
      if (estimates.size > 300) estimates.delete(estimates.keys().next().value!);
      // An estimate that throws is an answer that did not come, never an unhandled rejection.
      estimate = Promise.resolve()
        .then(() => estimateCost(yaml, region))
        .catch(() => undefined);
      estimates.set(key, estimate);
      // An answer that did not come is asked for again next time.
      void estimate.then((answer) => {
        if (answer === undefined) estimates.delete(key);
      });
    }
    return estimate;
  };

  /**
   * The price, and what each option of each resource's priced settings would cost.
   *
   * A size list that says "Large" makes the developer guess. Each option is the same file with that one setting
   * changed, priced the same way: the resource's own amount for its size list, and the stack's total for a change
   * that adds resources (a private database adds its access server). An option that composes the same file costs the
   * same and needs no request.
   */
  const priceWithOptions = async (
    current: CompositionResult,
    region: string | undefined
  ): Promise<PriceEstimate | undefined> => {
    return priceSettings({
      resources: current.config.resources,
      baseYaml: renderYaml(current),
      region,
      variantYaml: (name, setting, value) => {
        const variant =
          setting.preference === undefined
            ? withSetting(current, name, setting.id, value)
            : withPreference(current, setting.preference, value);
        return variant === undefined ? undefined : renderYaml(variant);
      }
    });
  };

  /** The generated file with another answer to one preference, which can add or remove resources. */
  const withPreference = (
    current: CompositionResult,
    preference: DeploymentPreferenceKey,
    value: SettingValue
  ): CompositionResult | undefined =>
    facts === undefined
      ? undefined
      : withTweaks(
          composeConfig({
            facts,
            projectName,
            preferences: { ...current.preferences, [preference]: value } as DeploymentPreferences,
            decisions: answers,
            engineVersions: versionJson.rds
          })
        );

  /** The same for a file edited by hand: each option is written into the text the way picking it would write it. */
  const priceEditWithOptions = async (yaml: string, region: string | undefined): Promise<PriceEstimate | undefined> => {
    const resources = resourcesOfText(yaml);
    if (resources === undefined) return estimateOnce(yaml, region);
    return priceSettings({
      resources,
      baseYaml: yaml,
      region,
      variantYaml: (name, setting, value) => {
        if (setting.preference !== undefined) {
          const current = composition;
          const variant = current && withPreference(current, setting.preference, value);
          return (
            current && variant && mergeText({ base: renderYaml(current), next: renderYaml(variant), edited: yaml })
          );
        }
        const outcome = settingWrites(resources[name]!, { setting: setting.id, value }, SETTINGS_CONTEXT);
        return 'refused' in outcome ? undefined : writeIntoText(yaml, propertiesOf(name), outcome.writes);
      }
    });
  };

  /**
   * Whether a repaired configuration is on the terms the user approved: it costs no more, and what holds data is
   * declared as it was. A price that cannot be told counts as a higher one.
   */
  const repairTerms = async ({
    before,
    after,
    region
  }: {
    before: CompositionResult;
    after: CompositionResult;
    region: string;
  }): Promise<{ isSame: boolean; price?: { before: PriceEstimate; after: PriceEstimate } }> => {
    const dataOf = (composed: CompositionResult) =>
      JSON.stringify(
        Object.entries(composed.config.resources).filter(([, resource]) => DATA_RESOURCE_TYPES.has(resource.type))
      );
    const [was, now] = await Promise.all([
      estimateOnce(renderYaml(before), region),
      estimateOnce(renderYaml(after), region)
    ]);
    const isSamePrice =
      was?.flatMonthly !== undefined &&
      now?.flatMonthly !== undefined &&
      now.flatMonthly <= was.flatMonthly &&
      JSON.stringify(was.unpricedFixed ?? []) === JSON.stringify(now.unpricedFixed ?? []);
    return {
      isSame: isSamePrice && dataOf(before) === dataOf(after),
      ...(was === undefined || now === undefined || was.monthly === now.monthly
        ? {}
        : { price: { before: was, after: now } })
    };
  };

  /** The file's price, and each option of each priced setting priced as the same file with that one option changed. */
  const priceSettings = async ({
    resources,
    baseYaml,
    region,
    variantYaml
  }: {
    resources: Record<string, { type: string; properties: Record<string, unknown> }>;
    baseYaml: string;
    region: string | undefined;
    variantYaml: (resourceName: string, setting: ResourceSetting, value: SettingValue) => string | undefined;
  }): Promise<PriceEstimate | undefined> => {
    const base = await estimateOnce(baseYaml, region);
    if (base?.flatMonthly === undefined) return base;
    const settings: NonNullable<PriceEstimate['settings']> = {};
    const missingFromBase = JSON.stringify(base.unpricedFixed ?? []);
    const record = (resource: string, setting: string, value: SettingValue, answer: PriceEstimate | undefined) => {
      // Two lower bounds compare only when the same charges are missing from both.
      const estimate = JSON.stringify(answer?.unpricedFixed ?? []) === missingFromBase ? answer : undefined;
      const resourceAmount = estimate?.resourceFlat?.[resource];
      settings[resource] ??= {};
      settings[resource][setting] = {
        ...settings[resource][setting],
        [String(value)]: {
          ...(resourceAmount === undefined ? {} : { resource: resourceAmount }),
          ...(estimate?.flatMonthly === undefined ? {} : { total: estimate.flatMonthly })
        }
      };
    };
    const variants: Array<() => Promise<void>> = [];
    for (const [name, resource] of Object.entries(resources)) {
      for (const setting of settingsForResource(resource, SETTINGS_CONTEXT)) {
        if (!setting.priced || setting.disabledReason !== undefined) continue;
        for (const option of setting.options) {
          if (option.disabledReason !== undefined) continue;
          if (option.value === setting.value) {
            record(name, setting.id, option.value, base);
            continue;
          }
          variants.push(async () => {
            const yaml = variantYaml(name, setting, option.value);
            if (yaml === undefined) return;
            record(name, setting.id, option.value, yaml === baseYaml ? base : await estimateOnce(yaml, region));
          });
        }
      }
    }
    await Promise.all(variants.map((variant) => variant()));
    return { ...base, settings };
  };

  /** `current` with one resource's setting changed, or undefined when the resource does not offer that value. */
  const withSetting = (
    current: CompositionResult,
    resourceName: string,
    setting: string,
    value: SettingValue
  ): CompositionResult | undefined => {
    const resource = current.config.resources[resourceName];
    if (resource === undefined) return undefined;
    const outcome = settingWrites(resource, { setting, value }, SETTINGS_CONTEXT);
    if ('refused' in outcome) return undefined;
    return {
      ...current,
      config: {
        ...current.config,
        resources: {
          ...current.config.resources,
          [resourceName]: { ...resource, properties: applyWrites(resource.properties, outcome.writes) }
        }
      }
    };
  };

  /**
   * Infrastructure choices that change nothing in this app: every other answer composes the same
   * file. The page does not ask them (an app pinned to one copy by its SQLite disk has no second
   * copy to keep online).
   */
  const choicesWithoutEffect = (current: CompositionResult): DeploymentPreferenceKey[] => {
    if (facts === undefined) return [];
    const currentFacts = facts;
    const baseYaml = renderYaml(current);
    return (Object.keys(DEPLOYMENT_PREFERENCE_OPTIONS) as DeploymentPreferenceKey[]).filter((key) =>
      DEPLOYMENT_PREFERENCE_OPTIONS[key]
        .filter((value) => value !== current.preferences[key])
        .every(
          (value) =>
            renderYaml(
              withTweaks(
                composeConfig({
                  facts: currentFacts,
                  projectName,
                  preferences: { ...current.preferences, [key]: value },
                  decisions: answers,
                  engineVersions: versionJson.rds
                })
              )
            ) === baseYaml
        )
    );
  };
  /** Worked out once per composition: each answer is a full composition, and state is built often. */
  let inertChoices: { of: CompositionResult; keys: DeploymentPreferenceKey[] } | undefined;
  const inertChoicesOf = (current: CompositionResult): DeploymentPreferenceKey[] => {
    if (inertChoices?.of !== current) inertChoices = { of: current, keys: choicesWithoutEffect(current) };
    return inertChoices.keys;
  };

  /**
   * Adopt a new composition, and refresh everything derived from it.
   *
   * The one door for composition changes — the first result, a changed decision or preference, a
   * repair — so nothing showing a derivative of the configuration can be looking at a stale one.
   * YAML is rendered inline because it is a string join; the TypeScript rendering runs Prettier, so
   * it arrives a beat later, like the price.
   */
  /** Returns the composition the session now holds. */
  const adoptComposition = (adopted: NonNullable<typeof composition>): NonNullable<typeof composition> => {
    for (const { secret, variable } of requiredSecretUses(adopted.config.resources)) {
      if (!secretVariables.has(secret)) secretVariables.set(secret, variable);
    }
    // Whatever produced it (an answer, a repair), the secrets the user removed stay removed.
    untweaked = withoutDismissedSecrets(adopted, dismissedSecrets);
    const held = withTweaks(untweaked);
    composition = held;
    // A different configuration is a different thing to deploy. The file on disk is a derivative: keeping its
    // handle would let a direct mode/answer request show one configuration while deploy reads the previously
    // written one.
    deployTarget = undefined;
    configFile = undefined;
    configEdit = undefined;
    renderConfigText(composition);
    // The request that caused this change gets the new state in its response, but other connected
    // tabs only hear broadcasts. Publish the synchronous YAML state now rather than making them
    // wait for pricing or TypeScript rendering to finish successfully.
    publish(buildState());
    repriceInBackground();
    void lookUpSecrets();
    return held;
  };
  /** The preview shows the file exactly as writing it would produce it, region included. */
  const renderConfigText = (next: NonNullable<typeof composition>): void => {
    const region = generatedRegion();
    configTextRegion = region;
    configText = { yaml: renderYaml(next, { region }) };
    void renderTypeScript(next, { region }).then((text) => {
      if (composition !== next || configTextRegion !== region || configText === undefined) return;
      configText = { ...configText, typescript: text };
      publish(buildState());
    });
  };
  /**
   * Re-render the preview and the price when the region the file would declare has changed: the identity check
   * answered late, a recheck found another region, or the user picked one. The caller publishes.
   */
  const followDeclaredRegion = (): void => {
    // An edited file says its own region; the generated one catches up when the edits are discarded.
    if (composition === undefined || configEdit !== undefined || generatedRegion() === configTextRegion) return;
    renderConfigText(composition);
    repriceInBackground();
  };
  let failure: string | undefined;
  let choice: { agentId: string; modelId: string } | undefined;
  /** The analysis that runs now: how to stop it, and how to put back what the page showed before it. */
  let analysis: { controller: AbortController; restore: () => void } | undefined;
  /** What the scan read, and what the agent used so far. Both stay after the analysis, and belong to the last one. */
  let scan: { fileCount: number; files: string[] } | undefined;
  let analysisTokens: number | undefined;
  /** What the scan found by itself, while the agent still works on the rest. */
  let draft: WizardState['draft'];
  /** When the latest analysis began, so a page that reloads during it counts from there. */
  let analysisStartedAt: string | undefined;
  let configFile: WizardState['configFile'];
  /**
   * Who the deploy goes to AWS as: this machine's own credentials, or a connected account that Stacktape hands
   * short-lived credentials out for (`awsSource` decides which).
   */
  let identity: WizardAwsIdentity | undefined;
  /** The region the previewed configuration declares; the written file declares the same one. */
  let configTextRegion: string | undefined;
  /** The region the user picked before the file was written, kept once a file declares it. */
  let chosenRegion: string | undefined;
  /**
   * The region a generated file declares: the user's pick, the region the identity check reports, the region this
   * machine's AWS setup names, otherwise the one prices use. Computed on use, because the identity answers after the
   * page has rendered.
   */
  const generatedRegion = (): string =>
    chosenRegion ?? (identity?.available ? identity.region : undefined) ?? machineRegion ?? DEFAULT_PRICING_REGION;
  /** The region the file declares, or would declare if written now: the written file's or the edited one's first. */
  const declaredRegion = (): string => {
    if (configFile?.region !== undefined) return configFile.region;
    const edited = configEdit === undefined ? undefined : workingText();
    return (edited === undefined ? undefined : regionOfText(edited)) ?? generatedRegion();
  };
  let account: StacktapeAccount | undefined;
  /** The account check in flight, if any, so a deploy can wait for its answer instead of guessing. */
  let accountCheck: Promise<void> | undefined;
  /** Whether the latest deploy went through the Console, which decides between the Console link and the Console offer. */
  let deployedThroughConsole = false;
  /** How far the Console offer after an account-free deploy has got. Kept across redeploys. */
  let connection: Exclude<NonNullable<WizardState['consoleConnection']>['status'], 'linked'> = 'offered';
  let connectionDetail = '';
  /** AWS accounts connected from this session, which count as connected even before the account check lists them. */
  const connectedHere = new Set<string>();
  /** AWS accounts a deploy tried to connect first, which it never tries again, whatever the answer was. */
  const connectTried = new Set<string>();
  /** Set once the server exists. Its step is published; what it holds to authenticate never is. */
  let signInFlow: WizardSignInFlow | undefined;
  /** A sign-in on this page saved an API key, whether or not the account check has seen it yet. */
  let savedApiKey = false;
  /** The screen whose sign-up box the page showed last, and the screens it was counted on. */
  let accountBoxScreen: InitAccountScreen = 'deploy';
  const accountBoxScreens = new Set<InitAccountScreen>();
  let deployment: WizardDeployment | undefined;
  /** Counts the watches of what AWS does with a failed attempt; a newer deploy or the end of the session ends one. */
  let rollbackWatch = 0;
  let deployTarget: WizardState['deployTarget'];
  let checkingDeployTarget = false;
  /** The page's own look at the stack that runs now, or the last one. */
  let targetLook: Promise<unknown> | undefined;
  let pipeline: WizardState['pipeline'];
  /** The stage the pipeline file deploys, which names the identity it deploys as. */
  let pipelineStage: string | undefined;
  /** Creating that identity, for the plan it was asked for: a changed profile or stage starts again from the offer. */
  let accessRun:
    | (Pick<WizardPipelineAccess, 'status' | 'detail' | 'accessKeyId' | 'keyExists'> & { planKey: string })
    | undefined;
  /** Setup progress for one agent; a different chosen agent starts from the offer again. */
  let agentSetup: {
    agentId?: string;
    status: NonNullable<WizardState['codingAgentSetup']>['status'];
    detail?: string;
  } = { status: 'offered' };
  let mode: InfrastructureMode | undefined = initialMode;
  const answers: Record<string, string> = {};
  /** The AWS profile the user picked on the page. Absent: the one the CLI picks by itself. */
  let selectedProfile: string | undefined;
  /** The profiles on this machine, listed once and again on a recheck. */
  let profiles: WizardAwsProfile[] | undefined;
  let docker: boolean | undefined;
  /** The profile flag every AWS call from here passes, so the page, the target check and the deploy agree. */
  const profileInput = (): { profile?: string } => (selectedProfile === undefined ? {} : { profile: selectedProfile });
  /** The connected account picked on the page, or the one a deploy already went to. */
  let selectedAccount: string | undefined;
  /** A deploy already went out on this machine's own AWS credentials, so signing in later does not move the next one. */
  let staysOnLocalAws = false;

  /** The connected accounts Stacktape has credentials for. Access keys in the environment replace those credentials. */
  const managedAccounts = (): ConnectedAwsAccount[] =>
    account?.signedIn === true && environmentAws !== 'keys'
      ? (account.connectedAwsAccounts ?? []).filter((connected) => connected.isManaged)
      : [];

  /**
   * Whose AWS credentials everything on this page uses, by the rules of `stacktape deploy`: what the user picked, what
   * the environment selects, the saved default, the only connected account. With several, the user chooses.
   */
  const awsSource = (): { kind: 'local' | 'undecided' } | { kind: 'connected'; account: ConnectedAwsAccount } => {
    const managed = managedAccounts();
    const named = (name: string | undefined) => {
      const connected = managed.find((candidate) => candidate.name === name);
      return connected === undefined ? { kind: 'local' as const } : { kind: 'connected' as const, account: connected };
    };
    const picked = awsAccount ?? selectedAccount;
    if (picked !== undefined) return named(picked);
    if (selectedProfile !== undefined || staysOnLocalAws || environmentAws !== undefined) return { kind: 'local' };
    if (defaultAwsAccount !== undefined) return named(defaultAwsAccount);
    const connectedAwsAccounts = account?.connectedAwsAccounts ?? [];
    if (connectedAwsAccounts.length === 1) return named(connectedAwsAccounts[0]!.name);
    return { kind: managed.length === 0 ? 'local' : 'undecided' };
  };
  /** What tells one source from another. */
  const awsSourceKey = (): string => {
    const source = awsSource();
    return source.kind === 'connected' ? `connected ${source.account.awsAccountId}` : source.kind;
  };
  /** The source `identity` was resolved from. */
  let identitySource: string | undefined;

  /** How the commands this page runs select that account. */
  const targetInput = (): { profile?: string; awsAccount?: string } => {
    const source = awsSource();
    if (source.kind === 'connected') return { awsAccount: source.account.name };
    if (awsAccount !== undefined) return { ...profileInput(), awsAccount };
    // With an API key, a command prefers a connected account to a default profile nobody named. So it is named here.
    const namesProfile = environmentAws === undefined && identity?.available === true && deploysThroughConsole();
    const profile = selectedProfile ?? (namesProfile ? identity?.profile : undefined);
    return profile === undefined ? {} : { profile };
  };

  /** A sign-in on this page saved an API key, or may any moment. */
  const apiKeyMayAppear = (): boolean => savedApiKey || (signInFlow?.state().step ?? 'signed-out') !== 'signed-out';

  /**
   * While the AWS account a deploy goes to is not connected to the user's organization, the deploy and its checks leave
   * the API key aside and run on this machine's AWS credentials, exactly as without an account. The Deploy button
   * connects the account first (`accountToConnect`) unless the person switched that off or it failed; the deploy then
   * runs this way, and the Live screen offers the connection.
   *
   * Undefined: nothing to leave aside, or nothing is known, and the CLI decides by itself as `stacktape deploy` does.
   */
  const accountFreeRun = (): AccountFreeRun | undefined => {
    // Only this machine's own credentials can belong to an account that is not connected.
    if (awsAccount !== undefined || awsSource().kind !== 'local') return undefined;
    // Signed out, as far as the last check knows; a key that appears meanwhile must not change a running deploy.
    if (account?.signedIn !== true) return apiKeyMayAppear() ? {} : undefined;
    const { connectedAwsAccounts, isAwsAccountScoped, userId, organizationId } = account;
    if (connectedAwsAccounts === undefined || isAwsAccountScoped || identity?.available !== true) return undefined;
    const { accountId } = identity;
    const isConnected = connectedAwsAccounts.some((connected) => connected.awsAccountId === accountId);
    if (isConnected || connectedHere.has(accountId)) return undefined;
    return {
      ...(userId === undefined ? {} : { userId }),
      ...(organizationId === undefined ? {} : { organizationId })
    };
  };
  const accountFreeRunInput = (): { accountFreeRun?: AccountFreeRun } => {
    const run = accountFreeRun();
    return run === undefined ? {} : { accountFreeRun: run };
  };
  const deploysThroughConsole = (): boolean => account?.signedIn === true && accountFreeRun() === undefined;

  /**
   * The AWS account a deploy connects to the signed-in person's organization before it starts: one known not to be
   * connected, which no deploy of this session tried to connect yet. Undefined where the session cannot tell or connect.
   */
  const accountToConnect = (): string | undefined => {
    if (connectConsole === undefined || account?.signedIn !== true || accountFreeRun() === undefined) return undefined;
    if (identity?.available !== true || connectTried.has(identity.accountId)) return undefined;
    // Connecting from the Live screen already.
    if (connection === 'connecting' || connection === 'connected') return undefined;
    return identity.accountId;
  };

  /** What the page learns about the account. The IDs stay here. */
  const publicAccount = ({
    signedIn,
    detail,
    email,
    organization
  }: StacktapeAccount): WizardState['stacktapeAccount'] => ({
    signedIn,
    detail,
    ...(email === undefined ? {} : { email }),
    ...(organization === undefined ? {} : { organization }),
    ...(signedIn ? { deploysThroughConsole: deploysThroughConsole() } : {}),
    ...(signedIn && accountToConnect() !== undefined ? { connectsOnDeploy: true } : {})
  });

  const planKeyOf = (plan: PipelineAccessPlan) => `${plan.kind}:${plan.accountId}:${plan.name}`;
  const currentAccessPlan = (): PipelineAccessPlan | undefined =>
    pipeline === undefined || pipelineStage === undefined
      ? undefined
      : pipelineAccessPlan({
          host: pipeline.host,
          projectName,
          stage: pipelineStage,
          accountId: identity?.available === true ? identity.accountId : undefined,
          repository: gitRepository
        });
  const pipelineAccessState = (): { access?: WizardPipelineAccess } => {
    const plan = currentAccessPlan();
    if (plan === undefined) return {};
    const run = accessRun?.planKey === planKeyOf(plan) ? accessRun : undefined;
    return {
      access: {
        kind: plan.kind,
        name: plan.name,
        accountId: plan.accountId,
        ...(plan.kind === 'role' ? { roleArn: plan.roleArn } : {}),
        status: setUpPipelineAccess === undefined ? 'manual' : (run?.status ?? 'offered'),
        ...(run?.detail === undefined ? {} : { detail: run.detail }),
        ...(run?.accessKeyId === undefined ? {} : { accessKeyId: run.accessKeyId }),
        ...(run?.keyExists === undefined ? {} : { keyExists: run.keyExists })
      }
    };
  };

  const codingAgentSetupState = (): Pick<WizardState, 'codingAgentSetup'> => {
    // Offered once there is something deployed for the agent to work with.
    if (choice === undefined || deployment?.status !== 'succeeded') return {};
    const described = codingAgentSetup?.describe(choice.agentId);
    if (described === undefined) return {};
    return {
      codingAgentSetup: {
        agentId: choice.agentId,
        ...described,
        ...(agentSetup.agentId === choice.agentId
          ? { status: agentSetup.status, ...(agentSetup.detail === undefined ? {} : { detail: agentSetup.detail }) }
          : { status: 'offered' as const })
      }
    };
  };

  const consoleConnectionState = (): Pick<WizardState, 'consoleConnection'> => {
    if (deployment?.status !== 'succeeded') return {};
    // A session that does not check the account cannot know; it links, as it always did.
    if (stacktapeAccount === undefined || deployedThroughConsole) return { consoleConnection: { status: 'linked' } };
    return {
      consoleConnection:
        connection === 'failed' ? { status: 'failed', detail: connectionDetail } : { status: connection }
    };
  };

  /** The configuration under review: the edited text's when there is one. */
  const configInReview = () => {
    const edited = configEdit === undefined ? undefined : workingText();
    return edited === undefined ? composition?.config : configOfText(edited);
  };

  /** What the file under review says about sleep. */
  const sleepChoice = (): StageSleepChoice | undefined => stageSleepChoiceIn(configInReview());

  /**
   * "Sleep when unused" among the decisions: offered where it would save as much as a deploy thinks worth a tip, and
   * there for as long as it is on, so it can be turned off.
   */
  const sleepDecision = () => {
    const chosen = sleepChoice();
    if (chosen === undefined) return [];
    if (chosen === 'off' && (sleepPrice?.savesMonthly ?? 0) < SLEEP_SUGGESTION_MINIMUM_SAVING_USD) return [];
    return [
      {
        id: STAGE_SLEEP_DECISION,
        kind: STAGE_SLEEP_DECISION,
        chosen,
        alternatives: [...STAGE_SLEEP_OPTIONS],
        parameters: {
          databases: sleepPrice?.databases ?? 0,
          hasSeparateSite: hasSeparateSite(configInReview()?.resources)
        },
        evidence: [],
        notable: false
      }
    ];
  };

  const buildState = (): WizardState => ({
    phase:
      failure !== undefined
        ? 'failed'
        : composition !== undefined
          ? 'reviewing'
          : analysis !== undefined || start === undefined
            ? 'analysing'
            : 'ready',
    projectName,
    ...(repositoryPath === undefined ? {} : { repositoryPath }),
    ...(existingConfig === undefined ? {} : { existingConfig }),
    ...(targetInput().awsAccount === undefined ? {} : { awsAccount: targetInput().awsAccount }),
    ...(awsAccount !== undefined || managedAccounts().length === 0
      ? {}
      : {
          awsConnectedAccounts: {
            available: managedAccounts().map(({ name, awsAccountId }) => ({ name, accountId: awsAccountId })),
            ...(selectedAccount === undefined ? {} : { selected: selectedAccount })
          }
        }),
    ...(consoleUrl === undefined ? {} : { consoleUrl }),
    ...(cliCommand === undefined ? {} : { cliCommand }),
    ...(hasPackageJson === undefined ? {} : { hasPackageJson }),
    ...(agents.length === 0 ? {} : { agents }),
    ...(choice === undefined ? {} : { choice }),
    ...(analysisStartedAt === undefined ? {} : { analysisStartedAt }),
    ...(draft === undefined ? {} : { draft }),
    ...(scan === undefined ? {} : { scan }),
    ...(analysisTokens === undefined ? {} : { analysisTokens }),
    ...(configFile === undefined ? {} : { configFile }),
    region: declaredRegion(),
    ...(identity === undefined ? {} : { awsIdentity: identity }),
    ...(profiles === undefined || profiles.length === 0
      ? {}
      : {
          awsProfiles: { available: profiles, ...(selectedProfile === undefined ? {} : { selected: selectedProfile }) }
        }),
    ...(docker === undefined ? {} : { docker: { available: docker } }),
    ...(account === undefined ? {} : { stacktapeAccount: publicAccount(account) }),
    // Only while signed out: once the account check passes there is no step left to render.
    ...(signInFlow === undefined || account?.signedIn === true ? {} : { signIn: signInFlow.state() }),
    ...(deployment === undefined ? {} : { deployment }),
    ...(deployTarget === undefined ? {} : { deployTarget }),
    ...(gitHost === undefined ? {} : { gitHost }),
    ...(gitRepository === undefined ? {} : { gitRepository }),
    ...(mode === undefined ? {} : { mode }),
    ...(composition === undefined
      ? {}
      : {
          preferences: composition.preferences,
          recommendedPreferences: composition.recommendedPreferences,
          engineVersions: SETTINGS_CONTEXT.engineVersions as Record<string, string[]>
        }),
    ...(pipeline === undefined ? {} : { pipeline: { ...pipeline, ...pipelineAccessState() } }),
    ...(configEdit === undefined ? {} : { configEdit }),
    ...(setSecret === undefined
      ? {}
      : {
          secrets: {
            set: [...secretsSet],
            confirmed: secretsConfirmed,
            ...(secretLookup === undefined ? {} : { lookup: secretLookup }),
            ...(secretFailures.size === 0 ? {} : { failures: Object.fromEntries(secretFailures) })
          }
        }),
    ...(awsKeys === undefined ? {} : { awsKeys }),
    ...(awsSignIn === undefined ? {} : { awsSignIn }),
    ...(awsSso === undefined ? {} : { awsSso }),
    ...(dismissedSecrets.size === 0
      ? {}
      : {
          dismissedSecrets: [...dismissedSecrets],
          dismissedVariables: Object.fromEntries(
            [...dismissedSecrets].map((name) => [name, secretVariables.get(name) ?? name.toUpperCase()])
          )
        }),
    ...(nearbyApps === undefined || nearbyApps.length === 0 ? {} : { nearbyApps }),
    ...(nearbyAppKinds === undefined || Object.keys(nearbyAppKinds).length === 0 ? {} : { nearbyAppKinds }),
    ...codingAgentSetupState(),
    ...consoleConnectionState(),
    timeline,
    // Absent, rather than empty, while the mission runs: an empty facts object is indistinguishable
    // from "we looked and found nothing", which is a different and much more alarming answer.
    ...(facts === undefined || composition === undefined
      ? {}
      : {
          facts: {
            services: facts.services,
            dependencies: facts.dependencies,
            // Tool labels only — enough for the page to say "you already deploy with X", and for
            // the session summary to count it, without shipping the evidence twice.
            existingDeployments: facts.existingDeployments.map((entry) => ({
              tool: entry.tool,
              managesAws: entry.managesAws
            })),
            // From the composition, which carries the facts' own questions plus any it raised itself.
            decisions: [...composition.assumptions, ...sleepDecision()]
          },
          composition: {
            resources: composition.config.resources,
            provenance: composition.provenance,
            gaps: composition.gaps,
            unsetSettings: composition.unsetSettings,
            deployable: composition.deployable,
            ...(price === undefined ? {} : { price }),
            ...(priceUnavailable ? { priceUnavailable } : {}),
            ...(inertChoicesOf(composition).length === 0 ? {} : { inertChoices: inertChoicesOf(composition) }),
            // The file exactly as writing it would produce it, so the page shows the real artifact
            // rather than a re-rendering that could disagree with it.
            ...(configText === undefined ? {} : { configText })
          }
        }),
    answers,
    ...(failure === undefined ? {} : { error: failure })
  });

  /**
   * Publishes the current state and returns it as published, with its revision. The page drops a reply older than
   * what it holds, so a reply without a revision would be ignored.
   */
  const publishNow = (): WizardState => {
    publish(buildState());
    return currentPublished();
  };
  let currentPublished: () => WizardState = buildState;

  /** Compiles a configuration once per thing that changes its template. Asked for only where `templatePreview` is. */
  const compileYaml = (yaml: string): Promise<CompiledYaml> => {
    const region = regionOfText(yaml) ?? declaredRegion();
    const accountId = identity?.available === true ? identity.accountId : undefined;
    const consoleConnected = deploysThroughConsole();
    const key = JSON.stringify([yaml, region, accountId, consoleConnected]);
    const cached = templates.get(key);
    if (cached !== undefined) return cached;
    const parsed = parseYaml(yaml) as Record<string, unknown>;
    const stage = 'dev';
    const compiled = templatePreview!({
      config: parsed,
      projectName: typeof parsed.projectName === 'string' ? parsed.projectName : projectName,
      stage,
      region,
      ...(accountId === undefined ? {} : { accountId }),
      workingDir: repositoryRoot ?? process.cwd(),
      consoleConnected
    })
      .catch((error: unknown) => ({
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
        isInconclusive: true as const
      }))
      .then((compiledResult) => ({ result: compiledResult, stage, region }));
    templates.set(key, compiled);
    // A handful is plenty: the page asks for the current configuration, and going back to one is common.
    for (const old of [...templates.keys()].slice(0, -6)) templates.delete(old);
    return compiled;
  };

  /** What a deploy would refuse in an edited file. */
  const problemsOfEdit = async (edit: ConfigEdit): Promise<ConfigProblem[]> => {
    if (Object.keys(resourcesOfText(edit.yaml) ?? {}).length === 0) return [await nothingToDeploy(edit)];
    const { result: compiled } = await compileYaml(edit.yaml);
    if (!('error' in compiled) || compiled.isInconclusive === true) return [];
    // A problem the generated file has too is not one the edit made, and the page let that file through.
    const generated = configText?.yaml;
    if (generated !== undefined && generated !== edit.yaml) {
      const { result: unedited } = await compileYaml(generated);
      if ('error' in unedited && unedited.error === compiled.error) return [];
    }
    return configProblems(compiled.error, edit);
  };

  /** The text of an edited file with the configuration it defines, or why it defines none. */
  const readEdit = async (text: { yaml: string } | { typescript: string }): Promise<ConfigEdit> => {
    if ('yaml' in text) return { yaml: text.yaml, ...yamlError(text.yaml) };
    // TypeScript is run to learn the configuration it defines; the diagram, price and secrets follow that.
    const { typescript } = text;
    const evaluation = await evaluateTypescriptConfig({ source: typescript, projectName, region: declaredRegion() });
    if ('yaml' in evaluation) {
      const lockedSettings = await settingsWithoutPlace(typescript, evaluation.yaml);
      return {
        yaml: evaluation.yaml,
        typescript,
        ...(Object.keys(lockedSettings).length === 0 ? {} : { lockedSettings })
      };
    }
    return {
      // The last configuration it evaluated to, so the picture holds still while the text is being fixed.
      yaml: configEdit?.typescript === undefined ? (configText?.yaml ?? '') : configEdit.yaml,
      typescript,
      error: evaluation.error,
      ...(evaluation.line === undefined ? {} : { errorLine: evaluation.line })
    };
  };

  /**
   * Make an edited file the one under review, and find out whether it works. Until it is known to, the page keeps
   * showing and pricing the last one that did. `isTrusted` is a change the wizard itself made to a file that worked:
   * it counts at once, and is still checked.
   */
  const takeEdit = (edit: ConfigEdit, { isTrusted = false }: { isTrusted?: boolean } = {}): void => {
    configEditCount += 1;
    const count = configEditCount;
    const before = workingText();
    const show = (next: ConfigEdit) => {
      const shown = workingText();
      const region = declaredRegion();
      configEdit = next;
      if (workingText() !== shown) editChanged(region);
    };
    configFile = undefined;
    deployTarget = undefined;
    const meanwhile = before === undefined ? {} : { workingYaml: before };
    if (edit.error !== undefined) return show({ ...edit, ...meanwhile });
    if (templatePreview === undefined) return show(edit);
    show(isTrusted ? { ...edit, check: 'valid' } : { ...edit, check: 'checking', ...meanwhile });
    const findProblems = problemsOfEdit(edit).catch((): ConfigProblem[] => []);
    editCheck = findProblems.then((problems) => {
      if (count !== configEditCount || configEdit === undefined) return;
      const refused = configEdit.refused === undefined ? {} : { refused: configEdit.refused };
      show(
        problems.length === 0
          ? { ...edit, check: 'valid', ...refused }
          : { ...edit, check: 'invalid', problems, ...meanwhile, ...refused }
      );
      publish(buildState());
    });
  };

  /** The file the page goes by is another one: `region` is where the one before it deployed. */
  const editChanged = (region: string): void => {
    if (region !== declaredRegion()) forgetSecrets();
    repriceInBackground();
    void lookUpSecrets();
  };

  /** Back to the generated file. */
  const dropEdit = (): void => {
    if (configEdit === undefined) return;
    const region = declaredRegion();
    configEditCount += 1;
    configEdit = undefined;
    configFile = undefined;
    deployTarget = undefined;
    if (composition !== undefined && generatedRegion() !== configTextRegion) renderConfigText(composition);
    editChanged(region);
  };

  /** Resolves once the edit on screen, whichever it is by then, has been checked. */
  const editSettled = async (): Promise<void> => {
    if (configEdit?.check !== 'checking') return;
    await editCheck;
    await editSettled();
  };

  const isWorking = (edit: ConfigEdit): boolean => edit.error === undefined && edit.check !== 'invalid';

  const refuse = (refused: string): void => {
    if (configEdit !== undefined) configEdit = { ...configEdit, refused };
  };

  const inTurn = (change: () => Promise<void>): Promise<WizardState> => {
    const turn = editTurns.then(change).then(publishNow);
    editTurns = turn.catch(() => undefined);
    return turn;
  };

  /**
   * Adopt a recomposition of a file that has hand edits: the edits stay, and the lines that the recomposition changes
   * change around them. False, with nothing changed, when both change the same lines.
   */
  const adoptIntoEdit = async (adopted: CompositionResult): Promise<boolean> => {
    const edit = configEdit;
    const current = composition;
    if (edit === undefined || current === undefined || !isWorking(edit) || deploymentInFlight()) return false;
    const count = configEditCount;
    const settings = { region: configTextRegion ?? generatedRegion() };
    const without = withoutDismissedSecrets(adopted, dismissedSecrets);
    const next = withTweaks(without);
    const isTypescript = edit.typescript !== undefined;
    const render = (of: CompositionResult) =>
      isTypescript ? renderTypeScript(of, settings) : Promise.resolve(renderYaml(of, settings));
    const [base, changed] = await Promise.all([render(current), render(next)]);
    const text = mergeText({ base, next: changed, edited: edit.typescript ?? edit.yaml });
    const merged =
      text === undefined ? undefined : await readEdit(isTypescript ? { typescript: text } : { yaml: text });
    if (count !== configEditCount || deploymentInFlight()) return false;
    if (merged === undefined || merged.error !== undefined) {
      refuse("Couldn't apply this without overwriting your edits. Edit it in the file.");
      return false;
    }
    untweaked = without;
    composition = next;
    renderConfigText(next);
    takeEdit(merged, { isTrusted: edit.check !== 'checking' });
    return true;
  };

  /** The file composed again from the original facts plus everything the user has said so far. */
  const composeAgain = (preferences = composition!.preferences): CompositionResult =>
    composeConfig({
      facts: facts!,
      projectName,
      ...(mode === undefined ? { preferences } : { mode }),
      decisions: answers,
      engineVersions: versionJson.rds
    });

  const changePreference = (key: DeploymentPreferenceKey, value: SettingValue): WizardState | Promise<WizardState> => {
    const previousMode = mode;
    const change = () => {
      mode = undefined;
      return composeAgain({ ...composition!.preferences, [key]: value } as DeploymentPreferences);
    };
    if (configEdit !== undefined) {
      return inTurn(async () => {
        if (!(await adoptIntoEdit(change()))) mode = previousMode;
      });
    }
    adoptComposition(change());
    return buildState();
  };

  /** A setting written into an edited file. */
  const writeSettingIntoEdit = async (change: SettingChange): Promise<void> => {
    const edit = configEdit;
    if (edit === undefined || !isWorking(edit) || deploymentInFlight()) return;
    const count = configEditCount;
    const resources = resourcesOfText(edit.yaml) ?? {};
    const resource = resources[change.resource];
    if (resource === undefined) return;
    const outcome = settingWrites(resource, change, SETTINGS_CONTEXT);
    if ('refused' in outcome) return;
    if (edit.typescript === undefined) {
      takeEdit(await readEdit({ yaml: writeIntoText(edit.yaml, propertiesOf(change.resource), outcome.writes) }), {
        isTrusted: edit.check !== 'checking'
      });
      return;
    }
    const source = writeIntoTypescript(await readTypescriptConfig(edit.typescript), change.resource, outcome.writes);
    const next = source === undefined ? undefined : await readEdit({ typescript: source });
    if (count !== configEditCount) return;
    const expected = {
      ...resources,
      [change.resource]: { ...resource, properties: applyWrites(resource.properties ?? {}, outcome.writes) }
    };
    const isExact =
      next !== undefined && next.error === undefined && isSameConfig(resourcesOfText(next.yaml), expected);
    if (isExact) takeEdit(next, { isTrusted: edit.check !== 'checking' });
    else refuse("Couldn't update this because your code computes it. Edit it in the file.");
  };

  /** Sleep turned on or off in an edited file. */
  const writeSleepIntoEdit = async (sleepAnswer: StageSleepChoice): Promise<void> => {
    const edit = configEdit;
    if (edit === undefined || !isWorking(edit) || deploymentInFlight()) return;
    const count = configEditCount;
    const sleepWrite = {
      path: ['stackConfig', 'sleep'],
      ...(sleepAnswer === 'on' ? { value: SLEEP_WHEN_UNUSED } : {})
    };
    const source =
      edit.typescript === undefined
        ? writeIntoText(edit.yaml, [], [sleepWrite])
        : writeStackSettingIntoTypescript(await readTypescriptConfig(edit.typescript), [sleepWrite]);
    const next =
      source === undefined
        ? undefined
        : await readEdit(edit.typescript === undefined ? { yaml: source } : { typescript: source });
    if (count !== configEditCount) return;
    const expected = applyWrites(configOfText(edit.yaml) ?? {}, [sleepWrite]);
    if (next === undefined || next.error !== undefined || !isSameConfig(configOfText(next.yaml), expected)) {
      refuse("Couldn't update this because your code computes it. Edit it in the file.");
      return;
    }
    takeEdit(next, { isTrusted: edit.check !== 'checking' });
  };

  /** A region written into an edited file. */
  const writeRegionIntoEdit = async (region: string): Promise<void> => {
    const edit = configEdit;
    if (edit === undefined || !isWorking(edit) || deploymentInFlight()) return;
    const count = configEditCount;
    const source =
      edit.typescript === undefined
        ? writeRegionIntoText(edit.yaml, region)
        : writeRegionIntoTypescript(await readTypescriptConfig(edit.typescript), region);
    const next =
      source === undefined
        ? undefined
        : await readEdit(edit.typescript === undefined ? { yaml: source } : { typescript: source });
    if (count !== configEditCount) return;
    if (next === undefined || next.error !== undefined || regionOfText(next.yaml) !== region) {
      refuse("Couldn't set the region automatically. Edit it in the file instead.");
      return;
    }
    takeEdit(next, { isTrusted: edit.check !== 'checking' });
    chosenRegion = region;
  };

  const deploymentInFlight = (): boolean => deployment?.status === 'running' || deployment?.status === 'repairing';

  /** Set once the server exists, so the mission can push progress after the start request returns. */
  let publish: (state: WizardState) => void = () => {};

  const noteProgress = (entry: { kind: string; label: string }) => {
    timeline.push(entry);
    publish(buildState());
  };

  /** Stops the analysis that runs, if one does, and puts back what the page showed before it. */
  const stopAnalysis = (): boolean => {
    if (analysis === undefined) return false;
    const { controller, restore } = analysis;
    analysis = undefined;
    draft = undefined;
    controller.abort();
    restore();
    return true;
  };

  /** Counts the identity checks, so only the latest one publishes. */
  let identityCheck = 0;
  /** Forgets what was learned in one AWS account, before another one is used. */
  const leaveAwsAccount = (): void => {
    identity = undefined;
    deployTarget = undefined;
    forgetSecrets();
  };
  /** Deploys with a profile of this machine from here on, also when a connected account was in use. */
  const switchToProfile = (profile: string): void => {
    selectedProfile = profile;
    selectedAccount = undefined;
    leaveAwsAccount();
  };

  /** Ask AWS who this machine is, again if asked: a failure to ask is a failure to answer. */
  const resolveIdentity = async (): Promise<void> => {
    if (awsIdentity === undefined) return;
    identityCheck += 1;
    const check = identityCheck;
    const local = awsIdentity(profileInput()).catch((): WizardAwsIdentity => ({
      available: false,
      reason: 'rejected',
      detail: "Couldn't check your AWS credentials. Click Check again."
    }));
    // Signed in, the deploy can go through a connected account instead.
    if (stacktapeAccount !== undefined && account === undefined) await accountCheck;
    const source = awsSource();
    const sourceKey = awsSourceKey();
    const answer: WizardAwsIdentity =
      source.kind === 'connected'
        ? { available: true, accountId: source.account.awsAccountId, connectedAccount: source.account.name }
        : source.kind === 'undecided'
          ? { available: false, reason: 'choose-account', detail: 'Choose an AWS account.' }
          : await local;
    // Another profile or account was picked while this one was asked about: its own check publishes.
    if (check !== identityCheck) return;
    // A sign-in finished meanwhile, and the deploy goes through a connected account now.
    if (sourceKey !== awsSourceKey()) return resolveIdentity();
    identity = answer;
    identitySource = sourceKey;
    followDeclaredRegion();
    publish(buildState());
    if (answer.available) void lookUpSecrets();
  };

  /**
   * Asks AWS which of the secrets the configuration reads already exist where the deploy goes, so the page asks only
   * for the rest. Once per account, region and list of names, unless asked again.
   */
  const lookUpSecrets = async ({ again = false }: { again?: boolean } = {}): Promise<void> => {
    if (findSecrets === undefined || composition === undefined || identity?.available !== true) return;
    const region = declaredRegion();
    const edited = configEdit === undefined ? undefined : workingText();
    const names = requiredSecrets(
      (edited === undefined ? undefined : resourcesOfText(edited)) ?? composition.config.resources
    ).filter((name) => !secretsSet.has(name));
    const place = `${identity.accountId}|${region}`;
    const key = `${place}|${names.join(',')}`;
    if (names.length === 0 || (!again && key === secretLookupKey)) return;
    secretLookupKey = key;
    secretLookup = 'checking';
    publish(buildState());
    const found = await findSecrets({ names, region, ...targetInput() }).catch(() => undefined);
    // Another account or region was picked meanwhile: its own lookup answers.
    if (identity?.available !== true || place !== `${identity.accountId}|${declaredRegion()}`) return;
    for (const name of found ?? []) {
      secretsSet.add(name);
      secretFailures.delete(name);
    }
    secretLookup = found === undefined ? 'unavailable' : 'done';
    publish(buildState());
  };

  /** What was learned about the secrets in one account and region says nothing about another. */
  const forgetSecrets = (): void => {
    secretsSet.clear();
    secretsConfirmed = false;
    secretFailures.clear();
    secretLookup = undefined;
    secretLookupKey = undefined;
  };

  /** The profiles on this machine, for the page's profile picker. Names and kinds only. */
  const resolveProfiles = async (): Promise<void> => {
    if (awsProfiles === undefined) return;
    profiles = await awsProfiles().catch(() => undefined);
    publish(buildState());
  };

  const resolveDocker = async (): Promise<void> => {
    if (dockerAvailable === undefined) return;
    docker = await dockerAvailable().catch(() => false);
    publish(buildState());
  };

  /**
   * Raises the question of when a service's migration runs: the same decision an agent raises when it is unsure, so the
   * composer answers it from the reviewed command. False when the service has no migration to run.
   */
  const raiseMigrationDecision = (of: ProjectFacts, service: string): ProjectFacts | undefined => {
    const id = `migration-timing:${service}`;
    if (of.uncertainties.some((entry) => entry.id === id)) return of;
    const migration = of.migrations.find((entry) => entry.serviceName === service);
    if (migration === undefined) return undefined;
    return {
      ...of,
      uncertainties: [
        ...of.uncertainties,
        {
          id,
          kind: 'migration-timing-unknown',
          serviceName: service,
          command: migration.command,
          recommended: 'deploy-hook',
          blocksDeploy: false,
          evidence: migration.evidence,
          source: 'probe'
        }
      ]
    };
  };

  /**
   * Settles what the first deploy can decide by itself, once the project is read: a migration that nothing runs gets
   * the recommended way to run it, and a secret the app looks fine without is left out of the file. The Deploy step
   * shows both, and the user can change either.
   */
  const settleFirstDeploy = (composed: CompositionResult): void => {
    if (facts === undefined) return;
    for (const gap of composed.gaps) {
      const service = /^(.+)\.migrations$/.exec(gap.subject)?.[1];
      if (service === undefined || !gap.message.includes('but nothing in your project runs "')) continue;
      const raised = raiseMigrationDecision(facts, service);
      if (raised === undefined) continue;
      facts = raised;
      const id = `migration-timing:${service}`;
      answers[id] ??= recommendedMigrationTiming(migrationRunnerOf(composed.config.resources, service), docker);
    }
    const variables = facts.services.flatMap((service) => service.environmentVariables);
    for (const name of secretsToLeaveOut(requiredSecretUses(composed.config.resources), variables)) {
      dismissedSecrets.add(name);
    }
  };

  /** Connects the AWS account to the Console, once signed in. Answers over the event stream. */
  const startConnecting = () => {
    if (connection === 'connecting' || connection === 'connected') return;
    connection = 'connecting';
    publish(buildState());
    void (async () => {
      const outcome =
        connectConsole === undefined
          ? {
              ok: false,
              detail: `The wizard can't connect this AWS account. Run ${cliCommand ?? 'stacktape'} connect in your terminal.`
            }
          : await connectConsole(profileInput()).catch((error: unknown) => ({
              ok: false,
              detail: error instanceof Error ? error.message : String(error)
            }));
      // Set aside while it ran: the user said not now, so the result is not pushed at them.
      if (connection !== 'connecting') return;
      if (outcome.ok && identity?.available === true) connectedHere.add(identity.accountId);
      connection = outcome.ok ? 'connected' : 'failed';
      connectionDetail = outcome.detail;
      publish(buildState());
      // The next deploy goes through the Console.
      if (outcome.ok) void resolveAccount();
    })();
  };

  const checkAccount = async (): Promise<void> => {
    if (stacktapeAccount === undefined) return;
    const wentThroughConsole = deploysThroughConsole();
    account = await stacktapeAccount().catch((): StacktapeAccount => ({
      signedIn: false,
      detail: "Couldn't check your Stacktape account. Try again in a moment."
    }));
    // Signing in can move the deploy to a connected account. First, so the page never sees the old one with the sign-in.
    if (identity !== undefined && identitySource !== awsSourceKey() && !deploymentInFlight()) {
      leaveAwsAccount();
      void resolveIdentity();
    }
    // Signed in — from this page, or in a terminal while it was open. Either way an attempt still
    // in progress here has nothing left to do, and what it was holding is dropped.
    if (account.signedIn) signInFlow?.reset();
    // A deploy through the Console can go to another AWS account than one on this machine's credentials.
    if (deploysThroughConsole() !== wentThroughConsole && !deploymentInFlight()) deployTarget = undefined;
    // Signing in was the first half of connecting from the Console offer; the second follows by itself.
    if (account.signedIn && connection === 'signing-in') startConnecting();
    publish(buildState());
  };

  const resolveAccount = (): Promise<void> => {
    const check = checkAccount();
    accountCheck = check;
    return check;
  };

  if (signIn !== undefined) {
    signInFlow = createWizardSignIn({
      dependencies: signIn,
      onChange: () => publish(buildState()),
      onSignedIn: ({ method, isNewAccount }) => {
        // After a deploy that worked, only the Console offer opens a tab or a window. One with an email began in the box.
        if (deployment?.status === 'succeeded' && method !== 'email') return;
        onAccountEvent?.({
          name: isNewAccount ? ANALYTICS_EVENTS.initAccountSignedUp : ANALYTICS_EVENTS.initAccountSignedIn,
          properties: { screen: accountBoxScreen, method }
        });
      },
      confirmAccount: async () => {
        // Nothing is cleared meanwhile: a deploy that could start before the sign-in can still start now.
        savedApiKey = true;
        await resolveAccount();
        return account ?? { signedIn: false, detail: "Couldn't check your Stacktape account." };
      }
    });
  }

  /** The repository's file names, listed on the page's first request for them. */
  let repositoryTree: Promise<RepositoryTree> | undefined;

  const server = await startWizardServer({
    initialState: buildState(),
    ...(staticRoot === undefined ? {} : { staticRoot }),
    ...(watchStatic === undefined ? {} : { watchStatic }),
    ...(configSchemaPath === undefined ? {} : { configSchemaPath }),
    hooks: {
      ...(onPageCrash === undefined ? {} : { onPageCrash }),
      onRecheck: async () => {
        // Cleared first, so the page shows "checking…" rather than yesterday's answer while it waits.
        identity = undefined;
        account = undefined;
        deployTarget = undefined;
        publish(buildState());
        await Promise.all([resolveAccount(), resolveIdentity(), resolveProfiles(), resolveDocker()]);
        void lookUpSecrets({ again: true });
        return publishNow();
      },
      onStart: (requested) => {
        // Both ids are looked up in the lists this session published. Nothing typed in a browser
        // reaches an argument list; an unknown id is a rejected request, not a new option.
        const agent = agents.find((option) => option.id === requested.agentId);
        if (agent === undefined || agent.installed === false) {
          throw new Error("Couldn't use that analyzer. Choose one of the available options.");
        }
        if (!agent.models.some((model) => model.id === requested.modelId)) {
          throw new Error("Couldn't use that model. Choose a model available for this analyzer.");
        }
        // Idempotent rather than an error: a double-click, or a second tab, should not fail — and
        // must certainly not run the analysis twice on one subscription. Three exceptions: an analysis that found
        // nothing, which the page offers to repeat with an agent; a customer who asks for another analysis before
        // anything was deployed; and one who does not want to wait for the analysis that runs.
        const hasProposal = composition !== undefined && Object.keys(composition.config.resources).length > 0;
        if (start === undefined || deployment !== undefined) return;
        if ((analysis !== undefined || hasProposal) && requested.again !== true) return;
        stopAnalysis();

        // The proposal on screen steps aside while the project is read again, and comes back if that fails.
        const before = { composition, untweaked, facts, configText, configFile, configEdit, deployTarget };
        const beforeRun = { choice, analysisStartedAt, scan, analysisTokens, timeline: [...timeline] };
        composition = undefined;
        untweaked = undefined;
        facts = undefined;
        configText = undefined;
        configFile = undefined;
        configEdit = undefined;
        deployTarget = undefined;
        scan = undefined;
        analysisTokens = undefined;
        // This list is the state's own, so it is emptied in place.
        timeline.splice(0);

        // A failed analysis is not the end of the session: the page offers to try again, possibly
        // with a different agent, and a stale failure would keep the phase stuck on `failed`.
        failure = undefined;
        const controller = new AbortController();
        const run: NonNullable<typeof analysis> = {
          controller,
          restore: () => {
            ({ composition, untweaked, facts, configText, configFile, configEdit, deployTarget } = before);
            ({ choice, analysisStartedAt, scan, analysisTokens } = beforeRun);
            timeline.splice(0, timeline.length, ...beforeRun.timeline);
          }
        };
        analysis = run;
        analysisStartedAt = new Date().toISOString();
        choice = { agentId: requested.agentId, modelId: requested.modelId };
        if (requested.mode !== undefined) mode = requested.mode;
        publish(buildState());
        const compose = (from: ProjectFacts) =>
          composeConfig({
            facts: from,
            projectName,
            ...(mode === undefined ? {} : { mode }),
            ...(initialPreferences === undefined ? {} : { preferences: initialPreferences }),
            decisions: answers,
            engineVersions: versionJson.rds
          });
        // Deliberately not awaited: the mission takes tens of seconds and this is an HTTP handler.
        // The page is told it started, and hears the rest over the event stream.
        void start(
          choice,
          (entry) => {
            if (analysis === run) noteProgress(entry);
          },
          {
            signal: controller.signal,
            onScanned: (filesRead) => {
              if (analysis !== run) return;
              scan = { fileCount: filesRead.length, files: filesRead.slice(0, MAX_SCAN_FILES) };
              publish(buildState());
            },
            onTokens: (total) => {
              if (analysis !== run) return;
              analysisTokens = total;
              publish(buildState());
            },
            onDraft: (found) => {
              if (analysis !== run) return;
              const drafted = compose(found);
              const proposal = { services: found.services, resources: drafted.config.resources };
              draft = proposal;
              publish(buildState());
              // The price follows, as a composition's does.
              void estimateOnce(renderYaml(drafted), declaredRegion()).then((answer) => {
                if (draft !== proposal || answer === undefined) return;
                draft = { ...proposal, price: answer };
                publish(buildState());
              });
            }
          }
        ).then(
          async (finished) => {
            // Whether Docker runs decides how a site's migration runs by default; the answer is usually long in.
            await Promise.race([dockerCheck, new Promise((resolve) => setTimeout(resolve, 1_500).unref?.())]);
            if (analysis !== run) return;
            analysis = undefined;
            draft = undefined;
            facts = finished.facts;
            // A new proposal starts clean: what was changed on the last one was about that one.
            tweaks.clear();
            dismissedSecrets.clear();
            for (const id of Object.keys(answers)) delete answers[id];
            // Recomposed here rather than taken as-is: the mission composes with defaults, and the
            // mode the user picked on the first screen is what this configuration must reflect.
            settleFirstDeploy(compose(facts));
            adoptComposition(compose(facts));
            publish(buildState());
          },
          (error: unknown) => {
            if (analysis !== run) return;
            analysis = undefined;
            draft = undefined;
            failure = error instanceof Error ? error.message : "Couldn't read the project.";
            // The choice and what was read stay: they are what failed.
            ({ composition, untweaked, facts, configText, configFile, configEdit, deployTarget } = before);
            publish(buildState());
          }
        );
      },
      onStopAnalysis: () => {
        if (stopAnalysis()) publish(buildState());
        return currentPublished();
      },
      ...(openFolder === undefined ? {} : { onOpenFolder: openFolder }),
      onDeploy: async ({ stage, region, expected, connectAwsAccount }) => {
        // What was approved is what the page showed when the button was pressed, not what a look still running finds.
        // A deploy pressed during such a look waits for it: dropped, it would read as if the stack had changed.
        const previouslyReviewedTarget = deployTarget;
        if (expected.kind !== 'check' && previouslyReviewedTarget !== undefined) await targetLook;
        // Whether the deploy leaves an API key aside depends on the account, so a check still in flight is waited for.
        if (stacktapeAccount !== undefined && account === undefined) await accountCheck;
        // Nothing to deploy until there is a file, and never two deploys at once — which includes
        // while a repair is thinking, or a second concurrent loop starts underneath the first one.
        // Both are answered by doing nothing rather than by an error: the page reflects the state
        // it gets back.
        if (
          deploy === undefined ||
          configFile === undefined ||
          // The file declares the region, and later commands in the project read it there. Deploying elsewhere
          // would leave the stack where those commands do not look.
          (configFile.region !== undefined && configFile.region !== region) ||
          checkingDeployTarget ||
          deployment?.status === 'running' ||
          deployment?.status === 'repairing' ||
          // A gap is a known missing input, not an invitation to spend money learning the same fact
          // from CloudFormation. The page mirrors this, but this gate protects direct requests too.
          composition?.deployable !== true ||
          // The real wizard's target probe resolves the same connected account/profile as deploy.
          // Embedders without it retain the older ambient identity gate.
          (inspectDeployTarget === undefined && awsIdentity !== undefined && identity?.available !== true) ||
          awsSource().kind === 'undecided'
        ) {
          return;
        }

        const reviewedConfigFile = configFile;
        const reviewedComposition = composition;
        let targetExpectation: DeployTargetExpectation | undefined;
        if (inspectDeployTarget !== undefined) {
          checkingDeployTarget = true;
          const checkedSource = awsSourceKey();
          let problem: string | undefined;
          const check = inspectDeployTarget({
            configFile: reviewedConfigFile,
            stage,
            region,
            ...targetInput(),
            ...accountFreeRunInput()
          }).catch((error: unknown) => {
            problem = error instanceof Error && error.message !== '' ? error.message : undefined;
            return undefined;
          });
          if (expected.kind === 'check') targetLook = check;
          const observed = await check;
          checkingDeployTarget = false;
          // A target approval is for the configuration on screen when the check began. A concurrent
          // mode/decision/write request invalidates it even if account and stack name stayed equal.
          if (
            configFile !== reviewedConfigFile ||
            composition !== reviewedComposition ||
            checkedSource !== awsSourceKey()
          ) {
            deployTarget = undefined;
            publish(buildState());
            return;
          }
          if (observed === undefined) {
            deployTarget = {
              status: 'unverified',
              stackName: getStackName(projectName, stage),
              stage,
              region,
              detail:
                problem ??
                `Couldn't check if this stack already exists in AWS. Click Check again${targetInput().awsAccount === undefined ? ' or pick another AWS profile' : ''}.`
            };
            publish(buildState());
            return;
          }
          deployTarget = observed;
          publish(buildState());

          // The first click is read-only. The next is consent bound to the fresh account/name/region
          // and, for an update, the exact StackId. A changed observation simply returns to review.
          if (expected.kind === 'check' || observed.status === 'blocked') return;
          const sameReviewedIdentity =
            previouslyReviewedTarget !== undefined &&
            previouslyReviewedTarget.status !== 'unverified' &&
            previouslyReviewedTarget.accountId === observed.accountId &&
            previouslyReviewedTarget.stackName === observed.stackName &&
            previouslyReviewedTarget.projectName === observed.projectName &&
            previouslyReviewedTarget.stage === observed.stage &&
            previouslyReviewedTarget.region === observed.region &&
            previouslyReviewedTarget.configSha256 === observed.configSha256;
          // The request body is not proof that the page actually displayed an observation. A
          // direct create/update POST becomes a read-only check; only a later request can confirm
          // the exact identity the session had already published.
          if (!sameReviewedIdentity) return;
          if (expected.kind === 'create') {
            if (previouslyReviewedTarget.status !== 'absent' || observed.status !== 'absent') return;
            targetExpectation = { ...observed, expected: 'create' };
          } else {
            if (expected.kind !== 'update') return;
            if (
              previouslyReviewedTarget.status !== 'updateable' ||
              previouslyReviewedTarget.stackId !== expected.stackId ||
              observed.status !== 'updateable' ||
              observed.stackId !== expected.stackId
            )
              return;
            targetExpectation = { ...observed, expected: 'update', stackId: observed.stackId };
          }
        } else if (expected.kind === 'check') {
          // A check is never a synonym for deploy when an embedding omitted the checker.
          return;
        }

        // Signed in with an AWS account that is not connected, the deploy connects it first, when the page says the
        // person agreed. It never stops the deploy: a connection that fails leaves the deploy as without one.
        const connectingAccount = connectAwsAccount === true ? accountToConnect() : undefined;
        if (connectingAccount !== undefined) connectTried.add(connectingAccount);

        // No sign-in is needed: signed out, the deploy runs on this machine's AWS credentials. Which of the two it is
        // decides what the page offers afterwards. Settled as the deploy itself starts, after connecting, so a sign-in
        // during the deploy changes nothing in it.
        let decidedRun: AccountFreeRun | undefined;
        let startedThroughConsole = false;
        const decideHowItRuns = () => {
          deployedThroughConsole = deploysThroughConsole();
          decidedRun = accountFreeRun();
          startedThroughConsole = deployedThroughConsole;
          if (account?.signedIn === false) {
            onAccountEvent?.({
              name: ANALYTICS_EVENTS.initDeployStartedWithoutAccount,
              properties: { screen: accountBoxScreen }
            });
          }
        };
        const runOfThisDeploy = (): AccountFreeRun | undefined =>
          decidedRun ?? (!startedThroughConsole && apiKeyMayAppear() ? {} : undefined);
        // This deploy and the next ones from this page go to the same place, whatever is connected (by this deploy
        // itself, too) or signed in to meanwhile.
        const source = awsSource();
        if (source.kind === 'connected') selectedAccount = source.account.name;
        else staysOnLocalAws = true;
        const startedAt = new Date().toISOString();
        deployment = {
          status: 'running',
          stage,
          region,
          commandLine: '',
          startedAt,
          events: [],
          lines: [],
          ...(connectingAccount === undefined
            ? {}
            : { connection: { status: 'running' as const, accountId: connectingAccount, startedAt } })
        };
        publish(buildState());

        /** Connects the AWS account the way `stacktape connect` does, with this machine's AWS credentials. */
        const connectFirst = async (accountId: string, connect: NonNullable<typeof connectConsole>) => {
          const outcome = await connect({ ...profileInput(), timeoutMs: CONNECT_BEFORE_DEPLOY_MS }).catch(
            (error: unknown) => ({ ok: false, detail: error instanceof Error ? error.message : String(error) })
          );
          if (outcome.ok) {
            connectedHere.add(accountId);
            // The organization's connections as the Console now lists them.
            await resolveAccount();
          } else {
            // The Live screen offers it again, with why it failed.
            connection = 'failed';
            connectionDetail = outcome.detail;
          }
          if (deployment?.connection !== undefined) {
            deployment = {
              ...deployment,
              connection: {
                ...deployment.connection,
                status: outcome.ok ? 'connected' : 'failed',
                endedAt: new Date().toISOString()
              }
            };
          }
          publish(buildState());
        };

        // A deploy emits hundreds of events in bursts. Publishing each one would send the whole
        // state to the page hundreds of times; the page only needs to keep up with a person's eyes.
        let pending = false;
        const publishSoon = () => {
          if (pending) return;
          pending = true;
          setTimeout(() => {
            pending = false;
            publish(buildState());
          }, PROGRESS_PUBLISH_INTERVAL_MS).unref?.();
        };

        // Every AWS resource of the stack operation, at its latest state: the record list below is capped, this is not.
        let resources = new Map<string, DeployResource>();

        const record = <T>(list: T[], entry: T, cap: number): T[] => {
          list.push(entry);
          // Oldest first out. A long deploy must not grow the state without bound, and the interesting
          // part of a deploy that is still running is always its tail.
          return list.length > cap ? list.slice(-cap) : list;
        };

        /** One attempt, start to finish. Resolves with the outcome rather than throwing. */
        const attemptDeploy = async (keepPartialProgress: boolean) => {
          try {
            return await deploy({
              configFile: configFile!,
              stage,
              region,
              ...targetInput(),
              ...(targetExpectation === undefined ? {} : { targetExpectation }),
              urlResourceNames:
                composition === undefined
                  ? []
                  : Object.entries(composition.config.resources)
                      .filter(([, resource]) => PUBLIC_URL_RESOURCE_TYPES.has(resource.type))
                      .map(([name]) => name),
              ...(keepPartialProgress ? { keepPartialProgress: true } : {}),
              accountFreeRun: runOfThisDeploy,
              onEvent: (event) => {
                if (deployment === undefined) return;
                // AWS resources are kept as their latest state, one entry each, however often CloudFormation reports.
                if (foldDeployResource(resources, event)) deployment.resources = deployResourceList(resources);
                // A successful deploy result can carry the complete detailed stack info. The page
                // needs the status, never that large/sensitive payload; URLs are resolved through
                // typed param:get calls instead of trusting output strings.
                const browserEvent = (() => {
                  if (typeof event !== 'object' || event === null || (event as { type?: unknown }).type !== 'result') {
                    return pageRecord(event);
                  }
                  const { data: _data, ...withoutData } = event as Record<string, unknown>;
                  return withoutData;
                })();
                if (browserEvent !== undefined) {
                  deployment.events = recordDeployEvent(deployment.events, browserEvent, MAX_DEPLOY_EVENTS);
                }
                publishSoon();
              },
              onLine: (line) => {
                if (deployment === undefined) return;
                deployment.lines = record(deployment.lines, line, MAX_DEPLOY_LINES);
                publishSoon();
              },
              onCommand: (commandLine) => {
                if (deployment !== undefined) deployment.commandLine = commandLine;
              }
            });
          } catch (error: unknown) {
            const message =
              error instanceof Error
                ? error.message
                : "Couldn't start the deploy. Check the settings above, or deploy from your terminal.";
            return { ok: false, code: 'DEPLOY_NOT_RUN', message };
          }
        };

        /**
         * Did this attempt get far enough to prove the stack already existed?
         *
         * Decides whether the next attempt may keep partial progress:
         * a failed *update* stops at `UPDATE_FAILED`, which `deploy` will run over, so whatever was
         * created survives for the retry. A failed *create* with rollback disabled would stop at
         * `CREATE_FAILED`, which the wizard's target check treats as unsafe, so the retry would stop
         * there. So the flag is only ever earned by an observed update.
         */
        const attemptWasUpdate = (): boolean =>
          (deployment?.events ?? []).some((entry) => {
            const event = entry as JsonlEvent;
            return event.type === 'stack' && event.action === 'update';
          });

        /**
         * The approval carried over to the repaired file: the same account, stack and kind of deploy, once AWS has
         * cleared the failed attempt. Undefined when anything else is there now, which is the user's to look at.
         */
        const approveRepairedFile = async (): Promise<DeployTargetExpectation | undefined> => {
          const approved = targetExpectation;
          if (approved === undefined || inspectDeployTarget === undefined) return undefined;
          const giveUpAt = Date.now() + REPAIR_TARGET_WAIT_MS;
          for (;;) {
            const run = runOfThisDeploy();
            const observed = await inspectDeployTarget({
              configFile: configFile!,
              stage,
              region,
              ...targetInput(),
              ...(run === undefined ? {} : { accountFreeRun: run })
            }).catch(() => undefined);
            if (observed === undefined) return undefined;
            if (observed.accountId !== approved.accountId || observed.stackName !== approved.stackName)
              return undefined;
            if (observed.status === 'absent' && approved.expected === 'create') {
              return { ...observed, expected: 'create' };
            }
            if (
              observed.status === 'updateable' &&
              approved.expected === 'update' &&
              observed.stackId === approved.stackId
            ) {
              return { ...observed, expected: 'update', stackId: observed.stackId };
            }
            const isClearing = observed.status === 'blocked' && observed.stackStatus?.endsWith('IN_PROGRESS') === true;
            if (!isClearing || Date.now() > giveUpAt) return undefined;
            await new Promise((resolve) => setTimeout(resolve, deployTargetPollMs));
          }
        };

        /**
         * AWS undoes a failed attempt after the deploy has reported it: the deploy child ends as the rollback begins.
         * The stack is looked at until AWS is done, so the page can say that the stack is ready for the next deploy,
         * or that AWS could not undo the attempt. Not awaited: it can take minutes.
         */
        const watchRollback = async (outcome: { code: string }, keptThisAttempt: boolean) => {
          const approved = targetExpectation;
          // Only a stack operation that failed is undone, and only an attempt deployed with rollback.
          if (
            outcome.code !== 'STACK_ERROR' ||
            keptThisAttempt ||
            approved === undefined ||
            inspectDeployTarget === undefined
          ) {
            return;
          }
          const watch = ++rollbackWatch;
          const say = (rollback: NonNullable<WizardDeployment['rollback']> | undefined) => {
            if (watch !== rollbackWatch || deployment?.status !== 'failed') return;
            const { rollback: _previous, ...rest } = deployment;
            deployment = rollback === undefined ? rest : { ...rest, rollback };
            publish(buildState());
          };
          say('running');
          const giveUpAt = Date.now() + REPAIR_TARGET_WAIT_MS;
          for (;;) {
            const run = runOfThisDeploy();
            // Without a file nothing can be looked at, as when the look fails.
            const file = configFile;
            const observed =
              file === undefined
                ? undefined
                : await inspectDeployTarget({
                    configFile: file,
                    stage,
                    region,
                    ...targetInput(),
                    ...(run === undefined ? {} : { accountFreeRun: run })
                  }).catch(() => undefined);
            if (watch !== rollbackWatch) return;
            const seen = rollbackSeen(observed, approved);
            if (seen !== 'working') return say(seen);
            if (Date.now() > giveUpAt) return say(undefined);
            await new Promise((resolve) => setTimeout(resolve, deployTargetPollMs));
            if (watch !== rollbackWatch) return;
          }
        };

        /**
         * Deploy, and if it fails for a reason the code could be wrong about, fix and try again.
         *
         * Not awaited by the caller, for the same reason `onStart` is not: this takes minutes and
         * the browser is holding an HTTP request open.
         */
        const runWithRepairs = async () => {
          // A new deploy: whatever watched the attempt before it has nothing more to say.
          rollbackWatch += 1;
          let keepProgressNextAttempt = false;
          for (let attempt = 1; ; attempt += 1) {
            // Remembered per attempt, because the failure report has to say what the *failed*
            // attempt left behind — resources that exist are resources that bill.
            const keptThisAttempt = keepProgressNextAttempt;
            const outcome = await attemptDeploy(keepProgressNextAttempt);
            if (outcome.ok || deployment === undefined || outcome.code === 'AFTER_DEPLOY_HOOK_FAILED') {
              const { urls, ...publicOutcome } = outcome;
              deployment = {
                ...deployment!,
                status: outcome.ok ? 'succeeded' : 'failed',
                outcome: publicOutcome,
                ...(urls === undefined ? {} : { urls })
              };
              publish(buildState());
              return;
            }

            const failed = summariseFailure({
              events: deployment.events as JsonlEvent[],
              resources: deployment.resources ?? [],
              lines: deployment.lines,
              outcome
            });

            // Decided from the attempt that just failed, before its events are cleared for the next
            // one. See `attemptWasUpdate` for why an update is the only state worth preserving.
            keepProgressNextAttempt = attemptWasUpdate();

            const canRetry =
              failed?.worthRetrying === true &&
              attempt < MAX_DEPLOY_ATTEMPTS &&
              repair !== undefined &&
              // A repair rewrites the file from the composition, which would throw away the user's own edits.
              configEdit === undefined &&
              facts !== undefined &&
              write !== undefined &&
              // "Files only" was an explicit decision that no agent reads this code. A failed
              // deploy does not revoke it — without that, declining an agent on the first screen
              // would quietly stop applying at the exact moment one gets used.
              choice?.agentId !== 'none';

            if (!canRetry) {
              deployment = {
                ...deployment,
                status: 'failed',
                outcome,
                ...(keptThisAttempt ? { keptPartialProgress: true } : {})
              };
              publish(buildState());
              void watchRollback(outcome, keptThisAttempt);
              return;
            }

            deployment = {
              ...deployment,
              status: 'repairing',
              repairStep: 'reading',
              outcome,
              ...(keptThisAttempt ? { keptPartialProgress: true } : {})
            };
            publish(buildState());

            const repaired = await repair!({
              facts: facts!,
              decisions: answers,
              preferences: composition!.preferences,
              failure: failed!,
              onProgress: (entry) => {
                timeline.push(entry);
                publishSoon();
              }
            }).catch(() => undefined);

            // Nothing learned, or nothing that changes the file. Trying AWS again with the same
            // configuration would fail the same way and cost the user the wait to find out.
            if (repaired === undefined || !repaired.changed) {
              deployment = {
                ...deployment,
                status: 'failed',
                outcome,
                repairs: [...(deployment.repairs ?? []), { attempt, applied: false }],
                ...(keptThisAttempt ? { keptPartialProgress: true } : {})
              };
              publish(buildState());
              void watchRollback(outcome, keptThisAttempt);
              return;
            }

            // Named by diffing what was reviewed against what will deploy now, so the page can say
            // where the configurations differ. Computed here, never taken from the agent's words.
            const reviewedBefore = composition!;
            const changedResources = changedResourceNames(reviewedBefore, withTweaks(repaired.composition));
            const previousConfigFile = configFile!;
            facts = repaired.facts;
            const adopted = adoptComposition(repaired.composition);
            const written = await write!({
              composition: adopted,
              format: previousConfigFile.format,
              region: previousConfigFile.region,
              // The file this session wrote is rewritten, not left broken beside a second one.
              ...(ownFile === undefined ? {} : { replaces: ownFile })
            });
            ownFile = written.path;
            configFile = { ...previousConfigFile, ...written };
            const fileText = (of: CompositionResult) => {
              const settings = { region: previousConfigFile.region };
              return previousConfigFile.format === 'typescript'
                ? renderTypeScript(of, settings)
                : renderYaml(of, settings);
            };
            const changes = changedLines(await fileText(reviewedBefore), await fileText(composition!));

            // It goes on by itself only on the terms the user approved: no higher price and the same databases. The
            // deploy refuses a file other than the approved one, so the target is looked at again for the new file.
            const terms = await repairTerms({ before: reviewedBefore, after: composition!, region });
            deployment = {
              ...deployment,
              repairStep: 'waiting',
              repairs: [
                ...(deployment.repairs ?? []),
                { attempt, applied: true, changes, ...(changedResources.length === 0 ? {} : { changedResources }) }
              ]
            };
            publish(buildState());
            repriceInBackground();
            const approved = terms.isSame && targetExpectation !== undefined ? await approveRepairedFile() : undefined;
            if (!terms.isSame || (targetExpectation !== undefined && approved === undefined)) {
              deployment = {
                ...deployment,
                status: 'failed',
                outcome,
                repairs: deployment.repairs!.map((entry) =>
                  entry.attempt === attempt
                    ? { ...entry, needsApproval: true, ...(terms.price === undefined ? {} : { price: terms.price }) }
                    : entry
                ),
                ...(keptThisAttempt ? { keptPartialProgress: true } : {})
              };
              publish(buildState());
              void watchRollback(outcome, keptThisAttempt);
              return;
            }
            targetExpectation = approved;

            deployment = {
              ...deployment,
              status: 'running',
              // A retry is a fresh attempt as far as the page is concerned; keeping the old stream
              // would make it look like one long failing deploy.
              events: [],
              resources: [],
              lines: []
            };
            resources = new Map();
            publish(buildState());
          }
        };

        // An account to connect is offered only where connecting is possible.
        if (connectingAccount === undefined || connectConsole === undefined) {
          decideHowItRuns();
          void runWithRepairs();
        } else {
          void connectFirst(connectingAccount, connectConsole).then(() => {
            decideHowItRuns();
            return runWithRepairs();
          });
        }
      },
      onAccountBoxShown: (screen) => {
        accountBoxScreen = screen;
        if (accountBoxScreens.has(screen)) return;
        accountBoxScreens.add(screen);
        onAccountEvent?.({ name: ANALYTICS_EVENTS.initAccountBoxShown, properties: { screen } });
      },
      onCodingAgentSetup: async () => {
        if (codingAgentSetup === undefined || choice === undefined) return;
        if (deployment?.status !== 'succeeded') {
          throw new Error("Couldn't connect a coding agent yet. Wait for the deploy to finish first.");
        }
        const agentId = choice.agentId;
        if (agentSetup.agentId === agentId && (agentSetup.status === 'running' || agentSetup.status === 'connected'))
          return;
        agentSetup = { agentId, status: 'running' };
        publish(buildState());
        void codingAgentSetup
          .setUp(agentId)
          .catch((error: unknown) => ({ ok: false, detail: error instanceof Error ? error.message : String(error) }))
          .then(({ ok, detail }) => {
            if (agentSetup.agentId !== agentId) return;
            agentSetup = { agentId, status: ok ? 'connected' : 'failed', detail };
            publish(buildState());
          });
      },
      onConnectConsole: async (returnAddress) => {
        // Offered only after an account-free deploy succeeded; anything else has nothing to accept.
        const offer = consoleConnectionState().consoleConnection;
        if (offer === undefined || offer.status === 'linked') return;
        if (connection === 'connecting' || connection === 'connected') return;
        if (account?.signedIn === true) {
          startConnecting();
          return;
        }
        connection = 'signing-in';
        publish(buildState());
        // One click both accepts and opens the sign-in window, so the sign-in starts with it.
        if (signInFlow !== undefined && signInFlow.state().step === 'signed-out') {
          await signInFlow.handle({ kind: 'start', window: { provider: 'console', returnAddress } });
          publish(buildState());
        }
      },
      onPipeline: async ({ stage, region }) => {
        // The pipeline deploys a configuration, so there has to be one. Nothing to say otherwise.
        if (writePipeline === undefined || configFile === undefined) return;
        pipeline = await writePipeline({ configFile, stage, region });
        pipelineStage = stage;
        publish(buildState());
      },
      onPipelineAccess: async ({ newKey }) => {
        const plan = currentAccessPlan();
        // A plan is there only for a written pipeline, which has its stage.
        const stage = pipelineStage;
        if (
          setUpPipelineAccess === undefined ||
          plan === undefined ||
          stage === undefined ||
          accessRun?.status === 'working'
        ) {
          return { state: buildState() };
        }
        const planKey = planKeyOf(plan);
        accessRun = { planKey, status: 'working' };
        publish(buildState());
        // The profile the page shows: the one picked there, else the one the identity check found.
        const through = targetInput().awsAccount;
        const profile = selectedProfile ?? (identity?.available === true ? identity.profile : undefined);
        const outcome = await setUpPipelineAccess({
          plan,
          newKey,
          stage,
          region: declaredRegion(),
          ...(through !== undefined ? { awsAccount: through } : profile === undefined ? {} : { profile })
        }).catch((error: unknown): PipelineAccessOutcome => ({
          ok: false,
          reason: 'failed',
          detail: `Couldn't set up AWS access: ${error instanceof Error ? error.message : String(error)}`
        }));
        // The page moved to another account or stage meanwhile: this answer is for a plan no longer shown.
        if (accessRun?.planKey !== planKey) return { state: buildState() };
        if (outcome.ok === false) {
          accessRun = {
            planKey,
            status: 'failed',
            detail: outcome.detail,
            ...(outcome.reason === 'key-exists' ? { keyExists: true as const } : {})
          };
          publish(buildState());
          return { state: buildState() };
        }
        accessRun = {
          planKey,
          status: 'done',
          detail: outcome.detail,
          ...(outcome.kind === 'user' ? { accessKeyId: outcome.accessKey.accessKeyId } : {})
        };
        publish(buildState());
        // The secret goes back in this answer only: not into the state every page receives.
        return { state: buildState(), ...(outcome.kind === 'user' ? { accessKey: outcome.accessKey } : {}) };
      },
      onMode: (nextMode) => {
        if (deploymentInFlight()) return buildState();
        mode = nextMode;
        // Same shape as a changed decision: recomposed from the original facts plus everything the
        // user has said so far, so switching back restores exactly what was there before.
        if (facts !== undefined && composition !== undefined) {
          adoptComposition(
            composeConfig({ facts, projectName, mode, decisions: answers, engineVersions: versionJson.rds })
          );
        }
        return buildState();
      },
      onRegion: (region) => {
        // A written file declares its region; it is picked before writing. Only a region the CLI deploys to can be
        // written into the file, and a deploy reads the file on disk.
        if (deploymentInFlight() || !(SUPPORTED_AWS_REGIONS as readonly string[]).includes(region)) {
          return buildState();
        }
        if (configEdit !== undefined) return inTurn(() => writeRegionIntoEdit(region));
        // Secrets live in a region: the ones found in the old one say nothing about the new one.
        if (region !== declaredRegion()) forgetSecrets();
        chosenRegion = region;
        // A written file declares the old region. Dropping its handle makes the page write it again before a deploy.
        if (configFile !== undefined && configFile.region !== region) {
          configFile = undefined;
          deployTarget = undefined;
        }
        followDeclaredRegion();
        void lookUpSecrets();
        return buildState();
      },
      onPreference: (change: DeploymentPreferenceChange) => {
        if (facts === undefined || composition === undefined || deploymentInFlight()) return buildState();
        return changePreference(change.key, change.value);
      },
      onSetting: (change: SettingChange) => {
        if (facts === undefined || composition === undefined || untweaked === undefined || deploymentInFlight()) {
          return buildState();
        }
        const edit = configEdit;
        // The file being shown: the edited text when there is one, which the setting then edits in place.
        const resources = edit === undefined ? composition.config.resources : resourcesOfText(edit.yaml);
        const resource = resources?.[change.resource];
        const setting =
          resource === undefined
            ? undefined
            : settingsForResource(resource, SETTINGS_CONTEXT).find((candidate) => candidate.id === change.setting);
        if (resource === undefined || setting === undefined || setting.disabledReason !== undefined) {
          return buildState();
        }
        if (setting.preference !== undefined) {
          // A preference recomposes the generated file: it can add the database's access server.
          const allowed = DEPLOYMENT_PREFERENCE_OPTIONS[setting.preference] as readonly SettingValue[];
          if (!allowed.includes(change.value)) return buildState();
          return changePreference(setting.preference, change.value);
        }
        if (edit !== undefined) return inTurn(() => writeSettingIntoEdit(change));
        const outcome = settingWrites(resource, change, SETTINGS_CONTEXT);
        if ('refused' in outcome) return buildState();
        const forResource = tweaks.get(change.resource) ?? new Map<string, SettingValue>();
        // Moved to the end: re-applied after anything it may depend on (copies running before the most copies).
        forResource.delete(change.setting);
        forResource.set(change.setting, change.value);
        tweaks.set(change.resource, forResource);
        adoptComposition(untweaked);
        return buildState();
      },
      onWrite: async (format) => {
        // Nothing composed means nothing to write. Not an error: a page that asks early is a page
        // that raced the run, and the state it gets back says plainly that there is no file.
        if (write === undefined || composition === undefined || deploymentInFlight()) return;
        // Decided now, not when the preview was rendered: the identity check may have answered since.
        await editSettled();
        const region = declaredRegion();
        const edit = configEdit;
        if (edit !== undefined && !isWorking(edit)) return;
        const replaces = ownFile === undefined ? {} : { replaces: ownFile };
        // An edited file is written in the format it was edited in, exactly as typed.
        const editedFormat = edit?.typescript === undefined ? 'yaml' : 'typescript';
        const written =
          edit === undefined
            ? await write({ composition, format, region, ...replaces })
            : await write({
                composition,
                format: editedFormat,
                region: regionOfText(edit.yaml) ?? region,
                contents: edit.typescript ?? edit.yaml,
                ...replaces
              });
        ownFile = written.path;
        // A later change of decisions rewrites the file to the region the user has already seen in it.
        chosenRegion = written.region ?? region;
        configFile = { ...written, format: edit === undefined ? format : editedFormat };
        deployTarget = undefined;
        publish(buildState());
      },
      onSignIn: async (action) => {
        // Nothing to sign in with, or nothing to sign in to. Answered by doing nothing, like a
        // deploy with no file: the state the page gets back says where things actually stand.
        if (signInFlow === undefined || account?.signedIn === true) return;
        await signInFlow.handle(action);
        publish(buildState());
      },
      onSignInReturn: (returned) => signInFlow?.receiveWindow(returned) ?? false,
      ...(repositoryRoot === undefined
        ? {}
        : {
            // Walked once: the page asks while the analysis reads, and nothing it lists changes meanwhile.
            onTree: () => (repositoryTree ??= readRepositoryTree({ repositoryRoot })),
            onFile: (path: string) =>
              readSeenFile({
                repositoryRoot,
                path,
                // Recomputed per request: the timeline grows while the agent reads, and the facts arrive at the end.
                seen: seenFilePaths({
                  timeline,
                  evidenceSources: [
                    facts,
                    composition?.provenance,
                    composition?.assumptions,
                    composition?.unsetSettings
                  ]
                })
              }),
            // Only the variables the configuration about to be deployed reads as secrets: the hand-edited text when
            // there is one, else the composition. No other key of `.env` leaves the file.
            onEnvironmentValues: () => {
              let resources: Record<string, unknown> = composition?.config.resources ?? {};
              if (configEdit !== undefined) {
                try {
                  const parsed = parseYaml(configEdit.yaml) as { resources?: unknown } | null;
                  resources =
                    typeof parsed?.resources === 'object' && parsed.resources !== null
                      ? (parsed.resources as Record<string, unknown>)
                      : {};
                } catch {
                  resources = {};
                }
              }
              return readEnvironmentValues({ repositoryRoot, names: new Set(requiredSecretVariables(resources)) });
            }
          }),
      onConfigText: (edit) =>
        // In turn with the settings: one picked right after typing is written into what was typed.
        inTurn(async () => {
          if (composition === undefined || deploymentInFlight()) return;
          let text: { yaml: string } | { typescript: string } | null;
          if (edit !== null && 'format' in edit) {
            // The edited file rewritten in the other format: what it defines stays, its comments and code do not.
            const current = configEdit;
            const isTypescript = current?.typescript !== undefined;
            if (
              current === undefined ||
              current.error !== undefined ||
              (edit.format === 'typescript') === isTypescript
            ) {
              return;
            }
            const typescript = isTypescript ? undefined : await yamlConfigToTypeScript(current.yaml).catch(() => '');
            if (typescript === '') return;
            text = typescript === undefined ? { yaml: current.yaml } : { typescript };
          } else {
            text = edit as Exclude<typeof edit, { format: string }>;
          }
          // Back to generated, or an edit that changed nothing: the composition is the file again.
          if (
            text === null ||
            ('yaml' in text && text.yaml === configText?.yaml) ||
            ('typescript' in text && text.typescript === configText?.typescript)
          ) {
            dropEdit();
            return;
          }
          const count = (configEditCount += 1);
          const read = await readEdit(text);
          if (count === configEditCount && !deploymentInFlight()) takeEdit(read);
        }),
      ...(templatePreview === undefined
        ? {}
        : {
            onTemplate: (): Promise<WizardTemplatePreview> => {
              const edit = configEdit;
              if (edit?.error !== undefined) {
                return Promise.resolve({
                  status: 'unavailable',
                  detail: 'The file has an error. Fix it to compile.'
                });
              }
              const yaml = edit?.yaml ?? configText?.yaml;
              if (yaml === undefined) {
                return Promise.resolve({ status: 'unavailable', detail: 'There is no configuration yet.' });
              }
              return compileYaml(yaml).then(({ result: preview, stage, region }): WizardTemplatePreview =>
                'error' in preview
                  ? { status: 'failed', config: yaml, error: preview.error }
                  : { status: 'ready', config: yaml, text: preview.text, owners: preview.owners, stage, region }
              );
            }
          }),
      onSecret: async ({ name, value, replace }) => {
        if (setSecret === undefined) return buildState();
        if (stacktapeAccount !== undefined && account === undefined) await accountCheck;
        const outcome = await setSecret({
          name,
          value,
          region: declaredRegion(),
          replace,
          ...targetInput(),
          ...accountFreeRunInput()
        }).catch((error: unknown) => ({
          ok: false,
          detail:
            error instanceof Error
              ? error.message
              : "Couldn't save this secret. Check your AWS credentials and permissions.",
          exists: undefined
        }));
        if (outcome.ok) {
          secretsSet.add(name);
          secretFailures.delete(name);
        } else {
          secretFailures.set(name, outcome.detail);
          // It exists after all, so it is in AWS; what the page says is that the new value was not written.
          if (outcome.exists === true) secretsSet.add(name);
        }
        return publishNow();
      },
      onSecretsConfirmed: (confirmed) => {
        secretsConfirmed = confirmed;
        return publishNow();
      },
      onSecretsCheck: async () => {
        await lookUpSecrets({ again: true });
        return publishNow();
      },
      onAwsSignIn: async (action) => {
        if (typeof action === 'object') {
          // Only a sign-in whose browser is on another computer takes a code.
          if (submitAwsSignInCode === undefined || awsSignIn?.status !== 'running' || awsSignIn.needsCode !== true) {
            return buildState();
          }
          const attempt = awsSignInAttempt;
          const accepted = await submitAwsSignInCode(action.code);
          if (attempt !== awsSignInAttempt || awsSignIn?.status !== 'running') return buildState();
          const running = { ...awsSignIn };
          delete running.codeProblem;
          awsSignIn = accepted.ok === true ? running : { ...running, codeProblem: accepted.detail };
          return publishNow();
        }
        if (action === 'browser') {
          if (awsBrowserSignIn === undefined || deploymentInFlight()) return buildState();
          stopAwsSignIn();
          stopAwsSso();
          awsSso = undefined;
          awsSignIn = { status: 'running', way: 'browser' };
          const attempt = awsSignInAttempt;
          const browserSignIn = awsBrowserSignIn({
            region: declaredRegion(),
            onPrompt: ({ url, needsCode }) => {
              if (attempt !== awsSignInAttempt) return;
              awsSignIn = { status: 'running', way: 'browser', url, ...(needsCode ? { needsCode } : {}) };
              publish(buildState());
            }
          });
          cancelAwsSignIn = browserSignIn.cancel;
          submitAwsSignInCode = browserSignIn.submitCode;
          // Not awaited: the person signs in in another tab, and the page hears the rest over the event stream.
          void browserSignIn.finished.then(async (outcome) => {
            if (attempt !== awsSignInAttempt) return;
            stopAwsSignIn();
            if (outcome.ok === false) {
              awsSignIn =
                outcome.reason === 'cancelled'
                  ? undefined
                  : { status: 'failed', way: 'browser', reason: outcome.reason, detail: outcome.detail };
              publish(buildState());
              return;
            }
            // The new profile is the one to deploy with: everything learned with another belongs to another account.
            awsSignIn = undefined;
            switchToProfile(outcome.profile);
            awsKeys = undefined;
            publish(buildState());
            await Promise.all([resolveIdentity(), resolveProfiles()]);
            publish(buildState());
          });
          return publishNow();
        }
        stopAwsSignIn();
        const profile = selectedProfile ?? identity?.profile;
        if (action === 'cancel' || signInToAws === undefined || profile === undefined) {
          awsSignIn = undefined;
          return publishNow();
        }
        awsSignIn = { status: 'running' };
        const attempt = awsSignInAttempt;
        const login = signInToAws({
          profile,
          onPrompt: (prompt) => {
            if (attempt !== awsSignInAttempt) return;
            awsSignIn = { status: 'running', ...prompt };
            publish(buildState());
          }
        });
        cancelAwsSignIn = login.cancel;
        submitAwsSignInCode = login.submitCode;
        // Not awaited: the user is in another tab for a while, and the page hears the rest over the event stream.
        void login.finished.then(async ({ ok, detail }) => {
          if (attempt !== awsSignInAttempt) return;
          stopAwsSignIn();
          awsSignIn = ok ? undefined : { status: 'failed', detail };
          if (ok) await resolveIdentity();
          else publish(buildState());
        });
        return publishNow();
      },
      onAwsSso: async (request) => {
        if (awsSsoSetup === undefined || deploymentInFlight()) return buildState();
        if (request.action === 'cancel') {
          stopAwsSso();
          awsSso = undefined;
          return publishNow();
        }
        if (request.action === 'start') {
          stopAwsSso();
          // One sign-in at a time: the browser one stops when the company one starts.
          if (awsSignIn?.way === 'browser') {
            stopAwsSignIn();
            awsSignIn = undefined;
          }
          const attempt = awsSsoAttempt;
          const { startUrl, region } = request;
          awsSso = { step: 'signing-in', startUrl, region };
          const ssoSignIn = awsSsoSetup.signIn({
            startUrl,
            region,
            onPrompt: (prompt) => {
              if (attempt !== awsSsoAttempt || awsSso === undefined) return;
              awsSso = { ...awsSso, ...prompt };
              publish(buildState());
            }
          });
          cancelAwsSso = ssoSignIn.cancel;
          // Not awaited: the person approves in another tab, and the page hears the rest over the event stream.
          void ssoSignIn.finished.then(async (outcome) => {
            if (attempt !== awsSsoAttempt) return;
            cancelAwsSso = undefined;
            if (outcome.ok === false) {
              awsSso = {
                step: 'form',
                startUrl,
                region,
                problem: { ...(outcome.field === undefined ? {} : { field: outcome.field }), detail: outcome.detail }
              };
              publish(buildState());
              return;
            }
            const only = outcome.accounts.length === 1 ? outcome.accounts[0]?.id : undefined;
            awsSso = {
              step: 'choosing',
              startUrl,
              region,
              accounts: outcome.accounts,
              ...(only === undefined ? {} : { accountId: only })
            };
            publish(buildState());
            if (only !== undefined) await loadSsoRoles(attempt, only);
          });
          return publishNow();
        }
        if (awsSso?.step !== 'choosing' || awsSso.accounts === undefined) return buildState();
        const ssoAccount = awsSso.accounts.find((entry) => entry.id === request.accountId);
        if (ssoAccount === undefined) return buildState();
        if (request.action === 'account') {
          awsSso = { ...awsSso, accountId: ssoAccount.id, roles: undefined, problem: undefined };
          await loadSsoRoles(awsSsoAttempt, ssoAccount.id);
          return publishNow();
        }
        if (awsSso.roles?.includes(request.roleName) !== true) return buildState();
        const choosing = awsSso;
        awsSso = { ...choosing, step: 'saving' };
        publish(buildState());
        let profile: string;
        try {
          profile = await awsSsoSetup.save({
            startUrl: choosing.startUrl,
            region: choosing.region,
            account: ssoAccount,
            roleName: request.roleName
          });
        } catch (error) {
          awsSso = {
            ...choosing,
            problem: { detail: `Couldn't save the profile: ${error instanceof Error ? error.message : String(error)}` }
          };
          return publishNow();
        }
        // The new profile is the one to deploy with: everything learned with another belongs to another account.
        awsSso = undefined;
        switchToProfile(profile);
        awsKeys = undefined;
        stopAwsSignIn();
        awsSignIn = undefined;
        publish(buildState());
        await Promise.all([resolveIdentity(), resolveProfiles()]);
        return publishNow();
      },
      onAwsKeys: async (keys) => {
        if (createAwsProfile === undefined) return buildState();
        awsKeys = { status: 'saving' };
        publish(buildState());
        const outcome = await createAwsProfile(keys).catch((error: unknown) => ({
          ok: false,
          detail: error instanceof Error ? error.message : "Couldn't save your access keys.",
          profile: undefined
        }));
        awsKeys = {
          status: outcome.ok ? 'saved' : 'failed',
          detail: outcome.detail,
          ...(outcome.profile === undefined ? {} : { profile: outcome.profile })
        };
        if (outcome.ok) {
          // Saved as a profile of their own, beside the ones already there: that profile is the one to deploy with.
          const current = selectedProfile ?? identity?.profile ?? 'default';
          if (outcome.profile !== undefined && (outcome.profile !== current || awsSource().kind !== 'local')) {
            switchToProfile(outcome.profile);
          }
          identity = undefined;
          deployTarget = undefined;
          publish(buildState());
          await Promise.all([resolveIdentity(), resolveProfiles()]);
        }
        return publishNow();
      },
      onAwsProfile: async (profile) => {
        // Only a profile this machine has, and never under a running deploy: it reads the profile it started with.
        if (profiles?.some((entry) => entry.name === profile) !== true || deploymentInFlight()) return buildState();
        const current = selectedProfile ?? (identity === undefined ? undefined : identity.profile);
        if (profile === current) return buildState();
        switchToProfile(profile);
        awsKeys = undefined;
        stopAwsSignIn();
        awsSignIn = undefined;
        publish(buildState());
        await resolveIdentity();
        return publishNow();
      },
      onConnectedAccount: async (name) => {
        const isOffered = awsAccount === undefined && managedAccounts().some((connected) => connected.name === name);
        if (!isOffered || deploymentInFlight()) return buildState();
        const current = awsSource();
        if (current.kind === 'connected' && current.account.name === name) return buildState();
        selectedAccount = name;
        selectedProfile = undefined;
        staysOnLocalAws = false;
        leaveAwsAccount();
        stopAwsSso();
        awsSso = undefined;
        awsKeys = undefined;
        stopAwsSignIn();
        awsSignIn = undefined;
        publish(buildState());
        await resolveIdentity();
        return publishNow();
      },
      onDismissSecret: ({ name, dismissed }) => {
        // The file is not changed under a deploy.
        if (facts === undefined || composition === undefined || deploymentInFlight()) return buildState();
        if (dismissed === dismissedSecrets.has(name)) return buildState();
        const mark = (isDismissed: boolean) => {
          if (isDismissed) dismissedSecrets.add(name);
          else dismissedSecrets.delete(name);
        };
        if (configEdit !== undefined) {
          return inTurn(async () => {
            mark(dismissed);
            if (!(await adoptIntoEdit(composeAgain()))) mark(!dismissed);
          });
        }
        mark(dismissed);
        // Recomposed from the facts, the decisions and the removals, like an answer: putting one back restores exactly
        // what was there.
        adoptComposition(composeAgain());
        return publishNow();
      },
      onAnswer: (decisionId, value) => {
        // Nothing to change before the mission has produced anything. During a deploy, a new
        // composition would drop the file the deploy is reading; the page locks these controls too.
        if (facts === undefined || composition === undefined || deploymentInFlight()) return buildState();
        // A setting of the whole stage, not a question about the code: in an edited file it is edited in place.
        if (decisionId === STAGE_SLEEP_DECISION) {
          const sleepAnswer = STAGE_SLEEP_OPTIONS.find((option) => option === value);
          if (sleepAnswer === undefined || sleepChoice() === undefined) return buildState();
          if (configEdit !== undefined) return inTurn(() => writeSleepIntoEdit(sleepAnswer));
        }
        const before = { facts, answer: answers[decisionId] };
        // "Run the migration on each deploy" for a migration nothing runs yet: the same decision an agent raises when it
        // is unsure, raised here by the user's click, so the composer emits the hook from the reviewed command.
        const migrationService = /^migration-timing:(.+)$/.exec(decisionId)?.[1];
        if (migrationService !== undefined) {
          const raised = raiseMigrationDecision(facts, migrationService);
          if (
            raised === undefined ||
            !['deploy-hook', 'release-command', 'service-startup', 'manual'].includes(value)
          ) {
            return buildState();
          }
          facts = raised;
        }
        answers[decisionId] = value;
        if (configEdit !== undefined) {
          return inTurn(async () => {
            answers[decisionId] = value;
            if (await adoptIntoEdit(composeAgain())) return;
            facts = before.facts;
            if (before.answer === undefined) delete answers[decisionId];
            else answers[decisionId] = before.answer;
          });
        }
        // Recomposed from the original facts plus the user's decisions. Nothing is edited in place,
        // so changing a decision back really does restore what was there before.
        adoptComposition(composeAgain());
        return buildState();
      }
    }
  });

  publish = server.publish;
  currentPublished = server.current;

  // Resolved in the background: asking AWS who we are takes a round trip, and the first screen has
  // nothing to do with AWS. By the time anyone reaches the deploy step the answer is already here.
  void resolveAccount();
  void resolveIdentity();
  void resolveProfiles();
  const dockerCheck = resolveDocker();

  // A session created with a finished result never goes through `onStart`, so its derived outputs —
  // the TypeScript text, the price — have to be kicked off here, now that `publish` can reach a page.
  if (composition !== undefined) {
    adoptComposition(composition);
  }

  // However the session ends — Ctrl+C or the idle timer — a sign-in still in progress ends with it:
  // the Google listener stops, and a password or token held for the next step is forgotten.
  void server.whenClosed.then(() => {
    signInFlow?.reset();
    stopAwsSignIn();
  });

  return {
    server,
    currentFacts: () => facts,
    close: async () => {
      signInFlow?.reset();
      rollbackWatch += 1;
      await server.close();
    }
  };
};

/**
 * Turn an agent event into a timeline entry the page can render.
 *
 * Tool calls only. The agent's own prose is deliberately dropped: it is model output produced while
 * reading untrusted files, and the rule this file opens with — an agent must never put words in
 * front of the user — applies to a progress headline as much as to a decision. The file feed shows
 * what is happening; the wording around it stays ours.
 */
export const toTimelineEntry = (event: AgentEvent): { kind: string; label: string } | undefined => {
  if (event.type === 'tool-call') return { kind: 'tool', label: `${event.name} ${event.summary}`.trim() };
  return undefined;
};

/** The engine versions the version setting offers: each engine's release lines, newest first. */
const SETTINGS_CONTEXT: SettingsContext = {
  engineVersions: Object.fromEntries(
    Object.keys(versionJson.rds).map((engine) => [
      engine,
      engineReleaseLines(engine, versionJson.rds as Record<string, readonly string[]>)
    ])
  )
};

/** The configuration edited text says, when it parses. */
const configOfText = (yaml: string): Record<string, unknown> | undefined => {
  try {
    const parsed = parseYaml(yaml) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

/** The resources an edited configuration declares, when it parses. */
const resourcesOfText = (
  yaml: string
): Record<string, { type: string; properties: Record<string, unknown> }> | undefined => {
  const resources = configOfText(yaml)?.resources;
  return resources !== null && typeof resources === 'object' && !Array.isArray(resources)
    ? (resources as Record<string, { type: string; properties: Record<string, unknown> }>)
    : undefined;
};

/** Where a resource's settings are written, in the configuration. */
const propertiesOf = (resourceName: string): string[] => ['resources', resourceName, 'properties'];

/**
 * Writes made below `base` to text someone edited, through the YAML document, so their comments, order and formatting
 * stay as they wrote them. A removal also removes a mapping it leaves empty.
 */
const writeIntoText = (yaml: string, base: readonly string[], writes: readonly SettingWrite[]): string => {
  const document = parseDocument(yaml);
  for (const write of writes) {
    const path = [...base, ...write.path];
    if (write.value !== undefined) {
      // A plain value goes into the node that is there, which keeps the comment after it.
      const isPlain = write.value === null || typeof write.value !== 'object';
      const isNewSection = !document.has(path[0]);
      document.setIn(path, isPlain ? write.value : document.createNode(write.value));
      // A section the file did not have goes above its resources, where the generated file puts it.
      const { contents } = document;
      if (isNewSection && isMap(contents)) {
        const [section] = contents.items.splice(-1);
        const at = contents.items.findIndex(({ key }) => isScalar(key) && key.value === 'resources');
        contents.items.splice(at === -1 ? contents.items.length : at, 0, section!);
      }
      continue;
    }
    document.deleteIn(path);
    for (let depth = path.length - 1; depth > base.length; depth -= 1) {
      const parent = document.getIn(path.slice(0, depth), true);
      if (!isMap(parent) || parent.items.length > 0) break;
      document.deleteIn(path.slice(0, depth));
    }
  }
  return document.toString({ lineWidth: 0 });
};

/** YAML text with the region it declares changed. */
const writeRegionIntoText = (yaml: string, region: string): string => {
  const document = parseDocument(yaml);
  document.set('region', region);
  return document.toString({ lineWidth: 0 });
};

/** Whether two configurations say the same: an object that is empty and one that is absent are the same thing. */
const isSameConfig = (left: unknown, right: unknown): boolean => {
  const plain = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(plain);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value)
        .map(([key, entry]) => [key, plain(entry)] as const)
        .filter(
          ([, entry]) =>
            entry !== undefined &&
            !(entry !== null && typeof entry === 'object' && !Array.isArray(entry) && Object.keys(entry).length === 0)
        )
    );
  };
  return isDeepStrictEqual(plain(left), plain(right));
};

/** The settings an edited stacktape.ts has no one place for, by resource: their values come from the user's code. */
const settingsWithoutPlace = async (typescript: string, yaml: string): Promise<Record<string, string[]>> => {
  const config = await readTypescriptConfig(typescript);
  const locked: Record<string, string[]> = {};
  for (const [name, resource] of Object.entries(resourcesOfText(yaml) ?? {})) {
    for (const setting of settingsForResource(resource, SETTINGS_CONTEXT)) {
      if (setting.disabledReason !== undefined || setting.preference !== undefined) continue;
      const other =
        setting.control === 'domain'
          ? 'www.example.com'
          : setting.options.find((option) => option.value !== setting.value && option.disabledReason === undefined)
              ?.value;
      if (other === undefined) continue;
      const outcome = settingWrites(resource, { setting: setting.id, value: other }, SETTINGS_CONTEXT);
      if ('refused' in outcome || writeIntoTypescript(config, name, outcome.writes) !== undefined) continue;
      (locked[name] ??= []).push(setting.id);
    }
  }
  return locked;
};

/** The `region` an edited configuration declares at its top level, when it declares one the CLI deploys to. */
const regionOfText = (yaml: string): string | undefined => {
  try {
    const parsed = parseYaml(yaml) as { region?: unknown } | null;
    const region = parsed?.region;
    return typeof region === 'string' && (SUPPORTED_AWS_REGIONS as readonly string[]).includes(region)
      ? region
      : undefined;
  } catch {
    return undefined;
  }
};

/** The parser's complaint about edited text, short enough for one line on the page. */
const yamlError = (yaml: string): { error?: string; errorLine?: number } => {
  try {
    const parsed = parseYaml(yaml) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        error:
          yaml.trim() === '' ? 'The file is empty. Undo or use Discard edits.' : 'Add a resources section to the file.'
      };
    }
    return {};
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0]! : "Couldn't parse this YAML.";
    const line = error instanceof YAMLParseError ? error.linePos?.[0].line : undefined;
    return {
      // The line is said once, by the page.
      error: plainYamlError(message.replace(/ at line \d+, column \d+:?$/, '')).slice(0, 240),
      ...(line === undefined ? {} : { errorLine: line })
    };
  }
};
