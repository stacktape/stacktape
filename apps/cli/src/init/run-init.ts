/**
 * `stacktape init`, from the CLI's point of view.
 *
 * Everything interesting happens elsewhere: the probes, the agent, the composer, the wizard. This
 * file's whole job is choosing *how* to present it and getting out of the way.
 *
 * Two presentations, one pipeline. The browser is the good one — it can show a diagram, a price and
 * the line of your own code that produced each resource. The terminal is the one that has to work
 * anyway: over SSH, in a container, in CI, on a machine with no browser. Neither is a reimplementation
 * of the other, because the missions and the composer sit underneath both.
 */

import { stacktapeConsoleUrl } from 'src/config/params';
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { detectAgents, type DetectedAgent } from './agent/detect';
import { modelFlagFor, modelsFor } from './agent/models';
import { findMostUsedAgent } from './agent/recent-use';
import { CliError } from '@utils/errors';
import { getStacktapeVersion } from '@utils/versioning';
import { detectRepository } from './cicd/detect-host';
import { setUpPipelineAccess, setUpPipelineAccessWithCli } from './cicd/pipeline-access';
import { writePipeline } from './cicd/write-pipeline';
import { CODING_AGENT_IDS, getCodingAgent, type CodingAgentId } from '@domain-services/coding-agent-setup/agents';
import { setUpCodingAgents } from '@domain-services/coding-agent-setup/setup';
import { browserIsElsewhere } from '@application-services/global-state-manager/aws-sign-in';
import {
  saveSsoSetupProfile,
  signInToAwsProfile,
  ssoSetupRoles,
  startSsoSetupSignIn,
  startWizardBrowserSignIn
} from './deploy/aws-sso';
import { resolveAwsIdentity } from './deploy/credentials';
import { findExistingSecrets, findExistingSecretsWithCli } from './deploy/find-secrets';
import { cliCommand } from './cli-command';
import { setSecretWithCli } from './deploy/set-secret';
import { findNearbyApps } from './nearby-apps';
import { getAwsProfileDescriptions, upsertAwsProfile } from '@utils/aws-config';
import { isDockerRunning } from '@utils/docker';
import { CONFIG_SCHEMA_PATH } from '../config/project-paths';
import { connectConsole, resolveStacktapeAccount } from './deploy/stacktape-account';
import {
  deployCommandLine,
  inspectDeployTarget,
  readResourceUrl,
  resolveSelfCommand,
  startDeploy,
  type DeployHandle
} from './deploy/run-deploy';
import { compileTemplatePreview } from './template-preview/compile';
import { runAgentSessionWithRetry } from './agent/session-runner';
import type { AgentEvent } from './agent/transport';
import {
  runGreenfieldMission,
  type AgentRunner,
  type GreenfieldResult,
  type RunGreenfieldOptions
} from './missions/greenfield';
import { projectNameFor } from './project-name';
import { createRailpackPlanner } from './railpack-planner';
import { runRepairMission } from './missions/repair';
import type { InfrastructureMode } from '@stacktape/config-inference/compose/modes';
import type { DeploymentPreferences } from '@stacktape/config-inference/compose/preferences';
import type { WizardAgentOption } from './server/wizard-server';
import type { WizardSignInDependencies } from './server/wizard-sign-in';
import { startWizardSession, toTimelineEntry } from './server/wizard-session';
import type { WizardServer } from './server/wizard-server';
import { SUPPORTED_AWS_REGIONS } from '@stacktape/config/aws-regions';
import { DEFAULT_PRICING_REGION, estimateMonthlyCost, type PriceEstimate } from './pricing';
import { reportInitAccountEvent, reportInitTelemetry, reportPageCrash, reportTelemetryAs } from './telemetry';
import {
  agentStepLine,
  deployedLine,
  deployFailedLines,
  deployingLine,
  describeResult,
  devDependencyLine,
  headlessNextSteps,
  nothingToDeployHints,
  readingLine,
  readLine,
  savedConfigLines,
  savedLine,
  sshForwardCommand,
  wizardEnding,
  wizardStartLines,
  type DeployProgress
} from './terminal-output';
import {
  findExistingConfig,
  renderYaml,
  writeComposedConfig,
  type ConfigFormat,
  type WriteConfigResult
} from './write-config';

type InitPresentation = 'browser' | 'terminal';

const isCodingAgentId = (id: string): id is CodingAgentId => (CODING_AGENT_IDS as readonly string[]).includes(id);

export type InitOptions = {
  repositoryRoot?: string;
  projectName?: string;
  /** Connected Stacktape AWS account name, required when no default disambiguates multiple accounts. */
  awsAccount?: string;
  /**
   * The AWS profile a deploy on this machine uses when not signed in: `AWS_PROFILE`, else the profile saved with
   * `stacktape defaults`. The wizard names the account it belongs to before deploying.
   */
  awsProfile?: string;
  /**
   * What this machine's environment selects AWS credentials with: access keys, or `AWS_PROFILE`. A signed-in deploy
   * uses it ahead of the connected accounts.
   */
  environmentAws?: 'keys' | 'profile';
  /** The connected AWS account saved with `stacktape defaults set`. */
  defaultAwsAccount?: string;
  /**
   * The region the CLI would deploy to on this machine: `AWS_DEFAULT_REGION`, `AWS_REGION`, the machine-wide default
   * (`stacktape defaults`), then the AWS profile's region. The new config declares it unless the user picks another.
   */
  machineRegion?: string;
  /** Where `machineRegion` came from, so the terminal can say why the file names that region. */
  machineRegionSource?: MachineRegionSource;
  /** Forced by `--headless`; otherwise decided by whether a browser can plausibly be opened. */
  presentation?: InitPresentation;
  /**
   * Which agent to use. `auto` takes the best installed one; a named agent fails if it is absent,
   * because silently doing something other than what was asked for is worse than stopping.
   */
  codingAgent?: 'auto' | 'claude-code' | 'codex' | 'none';
  /**
   * How much infrastructure to compose for.
   *
   * The one thing reading the repository cannot tell us: the same code deployed by two people can
   * legitimately want a $25 environment or a $200 one. Everything else is inferred.
   */
  mode?: InfrastructureMode;
  /** Explicit infrastructure choices. Primarily used by restored/non-browser sessions. */
  preferences?: Partial<DeploymentPreferences>;
  /** Directory holding the built wizard bundle. */
  wizardBundle?: string;
  /**
   * How the wizard signs someone in to Stacktape without sending them to a terminal.
   *
   * Supplied by the command, which owns the Cognito client and the persisted CLI state. Absent in
   * tests and embeddings, where the wizard falls back to asking for `stacktape login`.
   */
  signIn?: WizardSignInDependencies;
  /**
   * Which format the terminal presentation writes.
   *
   * The browser asks on the Review step instead, because by then the user has seen what is in the
   * file and the question is a real choice rather than a flag they set before knowing.
   */
  configFormat?: ConfigFormat;
  /** Injected in tests. */
  detect?: typeof detectAgents;
  /** Which agent is used most on this machine. Injected in tests. */
  findMostUsed?: () => Promise<DetectedAgent['id'] | undefined>;
  /**
   * Overrides how an agent session is run.
   *
   * Exists so the whole entry point can be exercised without spawning a real CLI and spending the
   * user's subscription. Production never passes it.
   */
  runSession?: typeof runAgentSessionWithRetry;
  /** Overrides the local price estimate in tests and offline qualification. */
  estimateCost?: typeof estimateMonthlyCost;
  openBrowser?: (url: string) => Promise<unknown>;
  /** The page of another run goes on with this one: no address is printed and no browser is opened. */
  continuesInOpenPage?: boolean;
  /** Whether a person reads this output and can answer a prompt here. Assumed when absent. */
  interactive?: boolean;
  onOutput?: (line: string) => void;
};

/**
 * Which installed agent to drive.
 *
 * The one used most on this machine, when that is known. Otherwise `detectAgents` already returns them best-first, so
 * this is just "the first one that can actually be driven as a session". Copilot is detected but not yet drivable, and picking it because it
 * happens to be installed would be worse than not offering it.
 */
export const chooseAgent = (
  available: readonly DetectedAgent[],
  requested: 'auto' | 'claude-code' | 'codex' | 'none' = 'auto',
  mostUsed?: DetectedAgent['id']
): DetectedAgent | undefined => {
  if (requested === 'none') return undefined;
  const drivable = available.filter((agent) => agent.id === 'claude-code' || agent.id === 'codex');
  return requested === 'auto'
    ? (drivable.find((agent) => agent.id === mostUsed) ?? drivable[0])
    : drivable.find((agent) => agent.id === requested);
};

/**
 * Whether the count decided which agent the page starts on. Only then may the page say that it is the one used most:
 * with one agent to choose, or one asked for by name, there was nothing to decide.
 */
export const isChosenByUse = (
  available: readonly DetectedAgent[],
  requested: 'auto' | 'claude-code' | 'codex' | 'none',
  mostUsed: DetectedAgent['id'] | undefined
): boolean => {
  const drivable = available.filter((agent) => AGENT_COPY[agent.id] !== undefined);
  return requested === 'auto' && drivable.length > 1 && drivable.some((agent) => agent.id === mostUsed);
};

/** How each agent is described on the first screen. Ours to write, like every other word the wizard says. */
const AGENT_COPY: Readonly<Record<string, { label: string; description: string }>> = {
  'claude-code': {
    label: 'Claude Code',
    description: 'Sends the files it reads to Anthropic, on your own plan.'
  },
  codex: {
    label: 'Codex',
    description: 'Sends the files it reads to OpenAI, on your own plan.'
  }
};

/**
 * The ways this project can be read, as the first screen offers them: the agents on this machine (the recommended one
 * first), then working without one, then the agents Stacktape can drive that are not installed (so the page can say what else there is).
 *
 * Working without an agent is a real option rather than a fallback: it reads nothing but the files
 * the probes already look at, costs nothing, and produces a configuration that leans on defaults
 * more often. Someone who does not want an agent near their code should be able to say so.
 */
export const agentOptions = (
  available: readonly DetectedAgent[],
  recommended: DetectedAgent | undefined,
  { isMostUsed = false }: { isMostUsed?: boolean } = {}
): WizardAgentOption[] => [
  ...available
    .filter((entry) => AGENT_COPY[entry.id] !== undefined)
    .toSorted((a, b) => Number(b.id === recommended?.id) - Number(a.id === recommended?.id))
    .map((entry) => ({
      id: entry.id,
      label: AGENT_COPY[entry.id]!.label,
      version: entry.version,
      description: AGENT_COPY[entry.id]!.description,
      models: modelsFor(entry.id).map(({ id, label, description }) => ({ id, label, description })),
      ...(entry.id === recommended?.id ? { recommended: true, ...(isMostUsed ? { mostUsed: true as const } : {}) } : {})
    })),
  {
    id: 'none',
    label: 'Stacktape, without AI',
    description: 'Free, and your code stays on this computer. You may have more to fill in yourself.',
    models: [{ id: 'default', label: 'None', description: 'No AI model is used.' }],
    ...(recommended === undefined ? { recommended: true } : {})
  },
  ...Object.entries(AGENT_COPY)
    .filter(([id]) => !available.some((entry) => entry.id === id))
    .map(([id, copy]) => ({
      id,
      label: copy.label,
      description: 'Not installed on this computer',
      models: [],
      installed: false as const
    }))
];

/** Said in both presentations, so naming the agent is never left implying that it read the code. */
export const AGENT_SKIPPED_NOTE =
  "The file scan found everything. Your coding agent didn't run, so no tokens were used.";

/** Every CI system sets one of these, and none of them has anyone looking at a screen. */
export const isUnattended = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.CI !== undefined || env.GITHUB_ACTIONS !== undefined || env.BUILDKITE !== undefined;

/** Whether opening a browser is plausible. Honest rather than clever: if in doubt, use the terminal. */
export const canOpenBrowser = (env: NodeJS.ProcessEnv = process.env): boolean => {
  // Asking for the terminal is `--headless`; this function only answers whether a browser is even
  // possible here.
  if (isUnattended(env)) return false;
  // A Linux box with no display server cannot open anything. macOS and Windows always can.
  if (process.platform === 'linux' && env.DISPLAY === undefined && env.WAYLAND_DISPLAY === undefined) return false;
  return true;
};

/**
 * Where the built wizard lives.
 *
 * Two answers, because there are two ways this runs. A release embeds the bundle beside the binary;
 * a development checkout has it wherever Vite last wrote it. Returning undefined is a supported
 * outcome — the server simply has nothing to serve, and the URL is still printed.
 */
/** The Stacktape config schema for the wizard's editor: beside a released binary, or in the workspace. */
const findConfigSchema = (): string | undefined =>
  [join(dirname(process.execPath), 'config-schema.json'), CONFIG_SCHEMA_PATH].find((path) => existsSync(path));

export const findWizardBundle = (): string | undefined => {
  const candidates = [
    process.env.STACKTAPE_WIZARD_BUNDLE,
    // Alongside a released binary. Its argv[1] is a virtual /$bunfs path, so only execPath points at the install.
    join(dirname(process.execPath), 'init-ui'),
    // A development checkout: apps/cli/... up to the repository root, then across.
    join(__dirname, '..', '..', '..', 'init-ui', 'dist'),
    join(process.cwd(), '..', 'init-ui', 'dist'),
    join(process.cwd(), 'apps', 'init-ui', 'dist')
  ].filter((path): path is string => path !== undefined);

  return candidates.find((path) => existsSync(join(path, 'index.html')));
};

export type InitOutcome = {
  presentation: InitPresentation;
  /** The best agent found, whether or not the user goes on to choose it. */
  agent?: DetectedAgent;
  /**
   * What the mission produced.
   *
   * Absent in browser mode: nothing has been read when `runInit` returns there, because the wizard
   * starts the analysis when the user asks it to and keeps the outcome in its own session.
   */
  result?: GreenfieldResult;
  /** What happened to the file on disk. Absent in browser mode, where the wizard owns the decision. */
  configFile?: WriteConfigResult;
  /** Present when a run without a browser found nothing to deploy and so wrote no file: how the command ends. */
  nothingToDeploy?: CliError;
  /** Present when a run without a browser wrote a file: what it would cost, and the commands that come next. */
  price?: PriceEstimate;
  nextSteps?: ReturnType<typeof headlessNextSteps>;
  /** Present only for the browser presentation; the caller keeps the process alive while it is open. */
  wizardUrl?: string;
  wizardServer?: WizardServer;
  /** Ends the session: what to print, whether its work was done, and whether a deploy is being cut short. */
  ending?: () => { lines: string[]; finished: boolean; stopsDeploy: boolean };
  close?: () => Promise<void>;
  /**
   * Resolves when the wizard server has shut down on its own — after half an hour with no page
   * connected and nothing running. The caller ends the session then, exactly as it would on Ctrl+C;
   * otherwise the process would linger for a wizard that no longer exists.
   */
  whenClosedItself?: Promise<void>;
};

/**
 * The region a new config declares unless the user picks one: the region the CLI would deploy to on this machine when
 * Stacktape deploys there, otherwise the one prices use. An unsupported `AWS_REGION` is never written into the file.
 */
export type MachineRegionSource =
  | { kind: 'environment'; variable: string }
  | { kind: 'stacktape-defaults' }
  | { kind: 'aws-profile'; profile: string };

/** The region the new config declares and where it comes from. */
export const describeRegionChoice = (
  region: string,
  machineRegion: string | undefined,
  source: MachineRegionSource | undefined
): string => {
  if (machineRegion === undefined || source === undefined) {
    return `${region} (Stacktape default, no AWS region set)`;
  }
  if (machineRegion !== region) return `${region} (Stacktape default, ${machineRegion} isn't supported)`;
  if (source.kind === 'aws-profile') return `${region} (from AWS profile "${source.profile}")`;
  if (source.kind === 'environment') return `${region} (from ${source.variable})`;
  return `${region} (from stacktape defaults)`;
};

export const regionForNewConfig = (machineRegion: string | undefined): string =>
  machineRegion !== undefined && (SUPPORTED_AWS_REGIONS as readonly string[]).includes(machineRegion)
    ? machineRegion
    : DEFAULT_PRICING_REGION;

export const runInit = async (options: InitOptions = {}): Promise<InitOutcome> => {
  const repositoryRoot = resolve(options.repositoryRoot ?? process.cwd());
  const projectName = options.projectName ?? (await projectNameFor(repositoryRoot));
  // The printed commands work where the person typed this one.
  const relativeRoot = relative(process.cwd(), repositoryRoot);
  const directory = relativeRoot.startsWith('..') ? repositoryRoot : relativeRoot;
  const directoryOption = directory === '' ? {} : { directory };
  const say = options.onOutput ?? (() => {});
  const sayAll = (lines: readonly string[]) => lines.forEach((line) => say(line));

  const requested = options.codingAgent ?? 'auto';
  // Counted while the agents are asked for their versions, which takes longer.
  const [available, mostUsed] =
    requested === 'none'
      ? [[], undefined]
      : await Promise.all([
          (options.detect ?? detectAgents)(),
          requested === 'auto' ? (options.findMostUsed ?? findMostUsedAgent)() : undefined
        ]);
  const agent = chooseAgent(available, requested, mostUsed);

  if (agent === undefined && requested !== 'auto' && requested !== 'none') {
    // Asked for by name and not there. Falling back to something else would be doing a different
    // thing than was requested, quietly, and charging someone's subscription for it.
    throw new CliError({
      category: 'MISSING_PREREQUISITE',
      code: 'INIT_CODING_AGENT_NOT_INSTALLED',
      message: `Couldn't find ${AGENT_COPY[requested]!.label}.`,
      hints: ['Install it, or run again without --coding-agent.']
    });
  }

  const presentation: InitPresentation = options.presentation ?? (canOpenBrowser() ? 'browser' : 'terminal');

  // Only in the terminal. In the browser the agent is the user's to choose on the first screen, and
  // announcing one here would be announcing a decision they have not made.
  if (presentation === 'terminal') {
    if (options.presentation === undefined && process.env.CI === undefined) {
      say(
        `No display found, so init is running in this terminal. To use the wizard instead, run ${cliCommand()} init --no-browser and open the link it prints.`
      );
    }
    if (agent !== undefined) {
      say(readingLine(AGENT_COPY[agent.id]!.label));
    } else {
      // Not an error without an agent: the probes alone produce a usable configuration, with more defaults in it.
      say(readingLine(undefined));
      if (requested !== 'none') say('Install Claude Code or Codex for a better config.');
    }
  }

  /** The runner for one chosen agent. */
  const runnerOf =
    (chosen: DetectedAgent, model: string | undefined): AgentRunner =>
    (input, hooks) =>
      (options.runSession ?? runAgentSessionWithRetry)(input, hooks, {
        provider: chosen.id as 'claude-code' | 'codex',
        executable: chosen.executable,
        ...(model === undefined ? {} : { model })
      });

  /** The runner for one chosen agent, or none at all — probes only, which is a valid choice. */
  const runnerFor = (chosen: DetectedAgent | undefined, model: string | undefined): AgentRunner | undefined =>
    chosen === undefined ? undefined : runnerOf(chosen, model);

  const mode = options.mode;

  const runMission = (
    runAgent: AgentRunner | undefined,
    onEvent: (event: AgentEvent) => void,
    { signal, onDraft, onScanned }: Pick<RunGreenfieldOptions, 'signal' | 'onDraft' | 'onScanned'> = {}
  ) =>
    runGreenfieldMission({
      repositoryRoot,
      projectName,
      ...(mode === undefined ? {} : { mode }),
      ...(options.preferences === undefined ? {} : { preferences: options.preferences }),
      onEvent,
      // The container builder answers what the repository and the convention table could not; the
      // eval harness deliberately runs without it so the baseline never depends on a binary.
      planner: createRailpackPlanner(repositoryRoot),
      ...(runAgent === undefined ? {} : { runAgent }),
      ...(signal === undefined ? {} : { signal }),
      ...(onDraft === undefined ? {} : { onDraft }),
      ...(onScanned === undefined ? {} : { onScanned })
    });

  if (presentation === 'terminal') {
    const result = await runMission(runnerFor(agent, undefined), (event) => {
      const step = event.type === 'tool-call' ? agentStepLine(event) : undefined;
      if (step !== undefined) say(step);
    });
    if (result.agentSkipped === true) say(AGENT_SKIPPED_NOTE);
    if (Object.keys(result.composition.config.resources).length === 0) {
      // Nothing is written: a file without resources would be taken for the user's own configuration on the next run.
      sayAll(describeResult({ ...result, composition: { ...result.composition, gaps: [] } }, { cli: cliCommand() }));
      const nearby = await findNearbyApps(repositoryRoot);
      return {
        presentation,
        ...(agent === undefined ? {} : { agent }),
        result,
        nothingToDeploy: new CliError({
          category: 'CONFIG_GENERATION',
          code: 'INIT_NOTHING_TO_DEPLOY',
          message: 'No deployable resources found in this folder. Nothing was saved.',
          hints: nothingToDeployHints({
            nearbyApps: nearby.map((app) => app.path),
            gaps: result.composition.gaps.map((gap) => gap.message),
            cli: cliCommand()
          })
        })
      };
    }

    // The file declares where the project deploys: the region this machine's AWS environment names, otherwise the
    // one prices use. The price describes that same file and region. No answer means no price, not an error.
    const region = regionForNewConfig(options.machineRegion);
    const price = await (options.estimateCost ?? estimateMonthlyCost)(
      renderYaml(result.composition, { region }),
      region
    );
    sayAll(describeResult(result, { cli: cliCommand(), ...(price === undefined ? {} : { price }) }));

    // Written even when questions are outstanding. The file is the useful artifact — someone reading
    // it can see what was worked out and finish the rest by hand — and refusing to write it would
    // leave a headless run with nothing to show for itself.
    const configFile = await writeComposedConfig({
      repositoryRoot,
      composition: result.composition,
      ...(options.configFormat === undefined ? {} : { format: options.configFormat }),
      ...(options.configFormat === 'typescript' ? { stacktapeVersion: getStacktapeVersion() } : {}),
      region
    });
    const { resources } = result.composition.config;
    const nextSteps = headlessNextSteps({
      configFile,
      resources,
      cli: cliCommand(),
      canPrompt: options.interactive ?? true,
      region,
      ...directoryOption,
      ...(options.awsAccount === undefined ? {} : { awsAccount: options.awsAccount })
    });
    sayAll(
      savedConfigLines({
        configFile,
        projectName,
        regionChoice: describeRegionChoice(region, options.machineRegion, options.machineRegionSource),
        resources,
        nextSteps
      })
    );

    // The same session summary the wizard sends, built from the finished run. Categories and
    // counts only; see `initTelemetryEvent` for the rule.
    await reportInitTelemetry(
      {
        phase: 'reviewing',
        projectName,
        choice: { agentId: agent?.id ?? 'none', modelId: 'default' },
        ...(mode === undefined ? {} : { mode }),
        preferences: result.composition.preferences,
        recommendedPreferences: result.composition.recommendedPreferences,
        configFile: { ...configFile, format: options.configFormat ?? 'yaml' },
        timeline: [],
        facts: {
          services: result.facts.services,
          dependencies: result.facts.dependencies,
          existingDeployments: result.facts.existingDeployments,
          decisions: result.composition.assumptions
        },
        composition: { resources: result.composition.config.resources, gaps: result.composition.gaps },
        answers: {}
      },
      { presentation: 'terminal', ...(result.agentSkipped === true ? { agentSkipped: true } : {}) }
    );

    return {
      presentation,
      ...(agent === undefined ? {} : { agent }),
      result,
      configFile,
      ...(price === undefined ? {} : { price }),
      nextSteps
    };
  }

  const bundle = options.wizardBundle ?? findWizardBundle();
  if (bundle === undefined) {
    // Says so rather than serving a blank page. A wizard that loads nothing and explains nothing is
    // the worst of the three outcomes here; the other two are a working wizard and a clear reason.
    say("Couldn't open the wizard UI (not built). Run `pnpm --filter @stacktape/init-ui build` or use `--headless`.");
  }

  // Looked up before the session starts, so the Review step can name the file it is about to write
  // rather than discovering the collision at the moment it writes.
  const existingConfig = findExistingConfig(repositoryRoot);
  // Where this project pushes, which decides whether a pipeline is worth offering at all.
  const repository = await detectRepository(repositoryRoot);

  // What the user actually picked on the first screen, once they have. The repair loop reads it so
  // a failed deploy is investigated by the agent and model they chose — never a different one.
  let activeChoice: { agent?: DetectedAgent; modelId: string } | undefined;
  /** How long the analysis took, for the session summary. Only the start wrapper sees both ends. */
  let analysisMs: number | undefined;
  /** Wall-clock time from the first paid attempt through its terminal retry/repair outcome. */
  let deployStartedAt: number | undefined;
  let deployMs: number | undefined;
  /** Set once the session is ending: a deploy cut short then is not reported as one that failed. */
  let closing = false;
  /** What the running deploy has done so far, for the last words if it is cut short. */
  let deployProgress: DeployProgress = 'preparing';
  let isFirstDeploy = false;
  const createdStacks = new Set<string>();
  /** The secrets this session wrote to AWS. */
  const savedSecrets = new Set<string>();
  /** The file the terminal last named, so saving the same one again prints nothing. */
  let namedConfigPath: string | undefined;
  /** The child must not outlive an explicit Ctrl+C/termination of the wizard. */
  let activeDeploy: DeployHandle | undefined;
  let activeTargetCheck: { controller: AbortController; finished: Promise<unknown> } | undefined;
  let agentWasSkipped = false;
  /** The AWS profile this session saved pasted keys as; a second save corrects the first. */
  let savedAwsProfile: string | undefined;
  const signInBrowser =
    options.openBrowser !== undefined && !browserIsElsewhere() ? { openBrowser: options.openBrowser } : {};
  /** The run for an app folder below this one, once the page has gone on to it. It is this session from then on. */
  let openedFolder: InitOutcome | undefined;
  let endWithOpenedFolder: () => void = () => {};
  const openedFolderEnded = new Promise<void>((resolveEnded) => {
    endWithOpenedFolder = resolveEnded;
  });

  // Opened before anything is read, and nothing is read until the user says so. The analysis spends
  // their own agent subscription, so it starts on a button they pressed after seeing what it will do
  // — not as a side effect of typing a command.
  const configSchemaPath = findConfigSchema();
  const session = await startWizardSession({
    projectName,
    repositoryPath: repositoryRoot,
    repositoryRoot,
    ...(existingConfig === undefined ? {} : { existingConfig }),
    ...(options.awsAccount === undefined ? {} : { awsAccount: options.awsAccount }),
    ...(options.environmentAws === undefined ? {} : { environmentAws: options.environmentAws }),
    ...(options.defaultAwsAccount === undefined ? {} : { defaultAwsAccount: options.defaultAwsAccount }),
    consoleUrl: new URL(stacktapeConsoleUrl()).origin,
    cliCommand: cliCommand(),
    hasPackageJson: existsSync(join(repositoryRoot, 'package.json')),
    agents: agentOptions(available, agent, { isMostUsed: isChosenByUse(available, requested, mostUsed) }),
    onPageCrash: reportPageCrash,
    ...(mode === undefined ? {} : { mode }),
    ...(options.preferences === undefined ? {} : { preferences: options.preferences }),
    timeline: [],
    start: async (choice, onProgress, { signal, onDraft, onScanned, onTokens }) => {
      const chosen = available.find((entry) => entry.id === choice.agentId);
      // Remembered for the repair loop: a failed deploy is investigated by the same agent and
      // model the user picked for the scan, not by whichever agent we happen to rank best.
      activeChoice = { ...(chosen === undefined ? {} : { agent: chosen }), modelId: choice.modelId };
      const analysisStartedAt = Date.now();
      analysisMs = undefined;
      say(readingLine(chosen === undefined ? undefined : AGENT_COPY[chosen.id]!.label));
      const result = await runMission(
        runnerFor(chosen, chosen === undefined ? undefined : modelFlagFor(chosen.id, choice.modelId)),
        (event) => {
          if (event.type === 'tokens') onTokens(event.total);
          const entry = toTimelineEntry(event);
          if (entry !== undefined) onProgress(entry);
        },
        { signal, onDraft, onScanned }
      )
        .then((finished) => {
          // What the scan alone found is never passed off as the agent's answer: the page offers both ways on.
          if (chosen !== undefined && finished.agent?.submitted === false) {
            throw new Error(
              finished.agent.errorMessage ??
                `${AGENT_COPY[chosen.id]!.label} read the project but didn't return a result.`
            );
          }
          return finished;
        })
        .catch((error: unknown) => {
          say(
            signal.aborted
              ? 'Stopped analyzing your project.'
              : "Couldn't analyze your project. Check the browser for details."
          );
          throw error;
        });
      analysisMs = Date.now() - analysisStartedAt;
      if (result.agentSkipped === true) {
        agentWasSkipped = true;
        onProgress({ kind: 'note', label: AGENT_SKIPPED_NOTE });
      }
      say(readLine(Object.keys(result.composition.config.resources).length));
      return result;
    },
    write: async ({ composition, format, region, contents, replaces }) => {
      const written = await writeComposedConfig({
        repositoryRoot,
        composition,
        format,
        ...(region === undefined ? {} : { region }),
        ...(contents === undefined ? {} : { contents }),
        ...(replaces === undefined ? {} : { replaces }),
        ...(format === 'typescript' ? { stacktapeVersion: getStacktapeVersion() } : {})
      });
      if (written.path !== namedConfigPath) {
        namedConfigPath = written.path;
        say(savedLine(written));
        const dependency = devDependencyLine(written);
        if (dependency !== undefined) say(`${dependency} Run: ${written.devDependency!.installCommand}`);
      }
      return written;
    },
    // Only with an agent. The probes read files, and a deploy failure is not in a file: without a
    // model there is nothing new to learn between one attempt and the next. The session enforces
    // the user's own choice on top of this — someone who picked "Files only" is never repaired by
    // an agent they declined, however good the one we detected is.
    ...(agent === undefined
      ? {}
      : {
          repair: async ({ facts, decisions, preferences, failure, onProgress }) => {
            const repairAgent = activeChoice?.agent ?? agent;
            const repairModel =
              activeChoice?.modelId === undefined ? undefined : modelFlagFor(repairAgent.id, activeChoice.modelId);
            say(`Asking ${AGENT_COPY[repairAgent.id]!.label} to inspect the deploy error.`);
            const repaired = await runRepairMission({
              repositoryRoot,
              projectName,
              facts,
              decisions,
              preferences,
              failure,
              runAgent: runnerOf(repairAgent, repairModel),
              onEvent: (event) => {
                const entry = toTimelineEntry(event);
                if (entry === undefined) return;
                onProgress(entry);
              }
            });
            say(
              repaired.changed
                ? 'Found a config fix. Check the browser to review it or follow the deploy.'
                : "The coding agent couldn't find a config fix. Check the error in the browser."
            );
            return repaired;
          }
        }),
    // A profile picked on the page wins over the one this run started with, for every AWS call below.
    awsIdentity: ({ profile }) =>
      resolveAwsIdentity({
        region: regionForNewConfig(options.machineRegion),
        ...((profile ?? options.awsProfile) === undefined ? {} : { profile: profile ?? options.awsProfile })
      }),
    awsProfiles: () => getAwsProfileDescriptions(),
    dockerAvailable: () => isDockerRunning(),
    machineRegion: regionForNewConfig(options.machineRegion),
    onAccountEvent: reportInitAccountEvent,
    stacktapeAccount: async () => {
      const account = await resolveStacktapeAccount();
      reportTelemetryAs(account);
      return account;
    },
    ...(options.signIn === undefined
      ? {}
      : {
          signIn: options.signIn,
          connectConsole: ({ profile, timeoutMs }) =>
            connectConsole({
              ...((profile ?? options.awsProfile) === undefined ? {} : { profile: profile ?? options.awsProfile }),
              ...(timeoutMs === undefined ? {} : { timeoutMs })
            })
        }),
    ...(repository === undefined ? {} : { gitHost: repository.host }),
    ...(repository?.slug === undefined ? {} : { gitRepository: repository.slug }),
    ...(repository === undefined
      ? {}
      : {
          writePipeline: async ({ configFile, stage, region }) => {
            const written = await writePipeline({
              repositoryRoot,
              host: repository.host,
              inputs: {
                configPath: configFile.filename,
                stage,
                region,
                projectName,
                // Pinned to the version that generated the file, so a release cannot silently
                // change what someone's pipeline does.
                cliVersion: getStacktapeVersion()
              }
            });
            say(savedLine(written));
            return {
              filename: written.filename,
              host: written.host,
              authSummary: written.authSummary,
              requiredSecrets: written.requiredSecrets,
              ...(written.existingPath === undefined ? {} : { existingPath: written.existingPath })
            };
          }
        }),
    ...(repository === undefined
      ? {}
      : {
          setUpPipelineAccess: async ({ plan, stage, region, profile, awsAccount, newKey }) => {
            const outcome =
              awsAccount === undefined
                ? await setUpPipelineAccess({
                    plan,
                    newKey,
                    ...((profile ?? options.awsProfile) === undefined ? {} : { profile: profile ?? options.awsProfile })
                  })
                : await setUpPipelineAccessWithCli({ plan, newKey, stage, region, awsAccount });
            // The access key's secret is on the page only, once.
            if (outcome.ok) say(`\n${outcome.detail} Your pipeline deploys to AWS account ${plan.accountId} with it.`);
            return outcome;
          }
        }),
    codingAgentSetup: {
      describe: (agentId) =>
        isCodingAgentId(agentId)
          ? { label: getCodingAgent(agentId).label, command: `${cliCommand()} mcp add --coding-agents ${agentId}` }
          : undefined,
      setUp: async (agentId) => {
        if (!isCodingAgentId(agentId)) return { ok: false, detail: 'This agent cannot be connected to Stacktape.' };
        const chosenAgent = getCodingAgent(agentId);
        const { agents, connectionCheck, projectEntries } = await setUpCodingAgents({
          agents: [chosenAgent],
          cwd: repositoryRoot
        });
        const [outcome] = agents;
        if (!outcome.ok) return { ok: false, detail: `${outcome.error} To set it up by hand: ${outcome.manualSetup}` };
        if (connectionCheck && !connectionCheck.ok) {
          return { ok: false, detail: `Couldn't start the Stacktape integration: ${connectionCheck.reason}` };
        }
        // Set up for the user, but this project's own entry still wins here: say what to remove, then try again.
        const [override] = projectEntries;
        if (override) {
          return {
            ok: false,
            detail: override.removeCommand
              ? `An older Stacktape entry in this project overrides the new one for ${chosenAgent.label}. Run \`${override.removeCommand}\` in this folder to remove it, then try again.`
              : `A Stacktape entry in ${override.location} overrides the new one for ${chosenAgent.label} in this project. Remove that entry unless your team needs it, then try again.`
          };
        }
        say(`Connected ${chosenAgent.label} to Stacktape.`);
        const reload = `${chosenAgent.reloadHint[0].toUpperCase()}${chosenAgent.reloadHint.slice(1)} to use Stacktape.`;
        return {
          ok: true,
          detail: outcome.server?.change === 'unchanged' ? `Stacktape is already set up. ${reload}` : reload
        };
      }
    },
    inspectDeployTarget: async ({ configFile, stage, region, profile, awsAccount, accountFreeRun }) => {
      const controller = new AbortController();
      const finished = inspectDeployTarget({
        request: {
          repositoryRoot,
          configPath: configFile.filename,
          projectName,
          stage,
          region,
          ...(accountFreeRun === undefined ? {} : { accountFreeRun }),
          ...(profile === undefined ? {} : { profile }),
          ...(awsAccount === undefined ? {} : { awsAccount })
        },
        signal: controller.signal
      });
      const active = { controller, finished };
      activeTargetCheck = active;
      try {
        return await finished;
      } finally {
        if (activeTargetCheck === active) activeTargetCheck = undefined;
      }
    },
    deploy: async ({
      configFile,
      stage,
      region,
      profile,
      awsAccount,
      keepPartialProgress,
      targetExpectation,
      urlResourceNames,
      accountFreeRun,
      onEvent,
      onLine,
      onCommand
    }) => {
      deployStartedAt ??= Date.now();
      const deployRequest = {
        repositoryRoot,
        configPath: configFile.filename,
        stage,
        region,
        projectName,
        ...(accountFreeRun === undefined ? {} : { accountFreeRun: accountFreeRun() }),
        ...(profile === undefined ? {} : { profile }),
        ...(awsAccount === undefined ? {} : { awsAccount }),
        ...(targetExpectation === undefined ? {} : { targetExpectation }),
        ...(keepPartialProgress === true ? { keepPartialProgress: true } : {})
      };
      onCommand(deployCommandLine(deployRequest));
      deployProgress = 'preparing';
      isFirstDeploy = targetExpectation?.expected === 'create';
      if (isFirstDeploy) createdStacks.add(`${stage} ${region}`);
      say(deployingLine({ projectName, stage, region }));

      // The CLI ends its stream with exactly one result event, and that is the authority on what
      // happened. The exit code is the fallback for a child that died without emitting one.
      let reported: { ok: boolean; code: string; message: string } | undefined;
      let resultCount = 0;
      const handle = startDeploy({
        request: deployRequest,
        onEvent: (event) => {
          if (event.type === 'result') {
            resultCount += 1;
            reported =
              resultCount === 1
                ? { ok: event.ok, code: event.code, message: event.message }
                : {
                    ok: false,
                    code: 'DEPLOY_PROTOCOL_INVALID',
                    message:
                      "Couldn't tell if the deploy succeeded because of an internal error. Check the deploy log below."
                  };
          }
          // From this phase on CloudFormation does the work, and it carries on if this process stops.
          if (event.type === 'event' && event.phase === 'DEPLOY') deployProgress = 'deploying';
          if (event.type === 'event' && event.phase === 'POST_DEPLOY') deployProgress = 'finishing';
          onEvent(event);
        },
        onLine
      });
      activeDeploy = handle;

      const exitCode = await handle.finished;
      if (activeDeploy === handle) activeDeploy = undefined;
      deployMs = Date.now() - deployStartedAt;
      const outcome =
        reported ??
        ({
          ok: exitCode === 0,
          code: exitCode === 0 ? 'OK' : 'DEPLOY_FAILED',
          message:
            exitCode === 0 ? 'Deployed.' : 'The deploy stopped without an error message. Check the deploy log below.'
        } as const);
      if (!outcome.ok) {
        // Stopped with the wizard. The session would otherwise take it for a failed deploy and start repairing it.
        if (closing) return new Promise<never>(() => {});
        sayAll(deployFailedLines(outcome.message));
        // A hook that failed after the deploy leaves the app running, so the page says where it is.
        if (outcome.code !== 'AFTER_DEPLOY_HOOK_FAILED') return outcome;
      }

      const urls = (
        await Promise.all(
          urlResourceNames.map(async (resourceName) => {
            const url = await readResourceUrl({
              request: {
                projectName,
                stage,
                region,
                resourceName,
                ...(accountFreeRun === undefined ? {} : { accountFreeRun: accountFreeRun() }),
                ...(profile === undefined ? {} : { profile }),
                ...(awsAccount === undefined ? {} : { awsAccount })
              }
            });
            return url === undefined ? undefined : { resourceName, url };
          })
        )
      ).filter((entry) => entry !== undefined);
      // Two resources behind one address (a site and its API on one domain) are one row that names both.
      const byUrl = new Map<string, string[]>();
      for (const { resourceName, url } of urls) byUrl.set(url, [...(byUrl.get(url) ?? []), resourceName]);
      const addresses = [...byUrl].map(([url, names]) => ({ resourceName: names.join(' and '), url }));
      if (outcome.ok) say(deployedLine(deployMs));
      return { ...outcome, urls: addresses };
    },
    ...(bundle === undefined ? {} : { staticRoot: bundle }),
    ...(configSchemaPath === undefined ? {} : { configSchemaPath }),
    // The CloudFormation view: this CLI compiles each template in a child of its own, offline.
    templatePreview: (request) => compileTemplatePreview(request, resolveSelfCommand()),
    setSecret: async ({ name, value, region, replace, profile, awsAccount, accountFreeRun }) => {
      const stored = await setSecretWithCli({
        name,
        value,
        region,
        replace,
        ...(accountFreeRun === undefined ? {} : { accountFreeRun }),
        ...(profile === undefined ? {} : { profile }),
        // For a connected account the command finds the credentials by itself, as a deploy does.
        ...(awsAccount !== undefined
          ? { awsAccount }
          : profile === undefined && options.awsProfile !== undefined
            ? { profile: options.awsProfile }
            : {})
      });
      if (stored.ok) savedSecrets.add(name);
      return stored;
    },
    findSecrets: ({ names, region, profile, awsAccount }) =>
      awsAccount === undefined
        ? findExistingSecrets({
            names,
            region,
            ...((profile ?? options.awsProfile) === undefined ? {} : { profile: profile ?? options.awsProfile })
          })
        : findExistingSecretsWithCli({ names, region, awsAccount }),
    // The CLI opens the sign-in page itself, as the page's own link would be blocked after waiting for AWS. Over SSH the
    // browser is on another computer: the page shows the link instead.
    signInToAws: ({ profile, onPrompt }) => signInToAwsProfile({ profile, onPrompt, ...signInBrowser }),
    // Without a browser here (SSH), AWS's page shows a code that the person pastes back on the wizard page.
    awsBrowserSignIn: ({ region, onPrompt }) => {
      const running = startWizardBrowserSignIn({ region, onPrompt, ...signInBrowser });
      return {
        ...running,
        finished: running.finished.then((outcome) => {
          if (outcome.ok) say(`\nSaved your AWS sign-in as AWS profile ${outcome.profile}.`);
          return outcome;
        })
      };
    },
    awsSsoSetup: {
      signIn: ({ startUrl, region, onPrompt }) => startSsoSetupSignIn({ startUrl, region, onPrompt, ...signInBrowser }),
      roles: (input) => ssoSetupRoles(input),
      save: async ({ startUrl, region, account, roleName }) => {
        const profile = await saveSsoSetupProfile({ startUrl, region, account, roleName });
        say(`\nSaved your AWS sign-in as AWS profile ${profile}.`);
        return profile;
      }
    },
    // On a machine without AWS profiles, the one the AWS chain reads first. Otherwise a new profile beside the others, so
    // no key another tool uses is replaced.
    createAwsProfile: async ({ accessKeyId, secretAccessKey }) => {
      const taken = new Set((await getAwsProfileDescriptions().catch(() => [])).map((entry) => entry.name));
      const profile =
        savedAwsProfile ??
        (taken.size === 0
          ? (options.awsProfile ?? 'default')
          : ['stacktape', ...Array.from({ length: 98 }, (_, index) => `stacktape-${index + 2}`)].find(
              (name) => !taken.has(name)
            )!);
      savedAwsProfile = profile;
      await upsertAwsProfile(profile, accessKeyId, secretAccessKey);
      say(`\nSaved your AWS access keys in AWS profile ${profile}.`);
      return { ok: true, profile, detail: `Saved as AWS profile ${profile} in ~/.aws/credentials.` };
    },
    ...(await (async () => {
      const apps = await findNearbyApps(repositoryRoot);
      return {
        openFolder: async (folder: string) => {
          say(`\nSwitched to ${folder}.`);
          openedFolder = await runInit({
            ...options,
            presentation: 'browser',
            repositoryRoot: join(repositoryRoot, folder),
            continuesInOpenPage: true
          });
          void openedFolder.whenClosedItself?.then(endWithOpenedFolder);
          return openedFolder.wizardServer!;
        },
        nearbyApps: apps.map((app) => app.path),
        nearbyAppKinds: Object.fromEntries(
          apps.flatMap((app) => (app.kind === undefined ? [] : [[app.path, app.kind]]))
        )
      };
    })()),
    // Only in a development checkout. A released CLI serves a bundle that cannot change underneath
    // it, so watching would burn a file handle to wait for something that never happens.
    ...(process.env.STP_DEV_MODE === 'true' ? { watchStatic: true } : {})
  });

  if (options.continuesInOpenPage !== true) {
    // Over SSH the browser is on another computer, so nothing is opened here. VS Code's remote terminal is the exception:
    // it forwards the port and opens the link on the person's side.
    const sshConnection = process.env.TERM_PROGRAM === 'vscode' ? undefined : process.env.SSH_CONNECTION;
    const openBrowser = sshConnection === undefined ? options.openBrowser : undefined;
    // Printed before the browser is asked to open, so the address is on screen whether or not that
    // works, and whatever the browser does with the window.
    sayAll(
      wizardStartLines({
        url: session.server.url,
        opensBrowser: openBrowser !== undefined,
        ...(sshConnection === undefined
          ? {}
          : {
              forwardCommand: sshForwardCommand({
                wizardUrl: session.server.url,
                sshConnection,
                username: userInfo().username
              })
            }),
        waitsUnread: options.interactive === false,
        cli: cliCommand()
      })
    );
    await (openBrowser ?? (async () => {}))(session.server.url).catch(() => {
      say("Couldn't open your browser. Open the link above.");
    });
  }

  let closed: Promise<void> | undefined;
  const close = async () => {
    closing = true;
    const targetCheckToStop = activeTargetCheck;
    if (targetCheckToStop !== undefined) {
      targetCheckToStop.controller.abort();
      await settledWithin(targetCheckToStop.finished, 2_000);
    }
    const deploymentToStop = activeDeploy;
    if (deploymentToStop !== undefined) {
      // The deploy removes what it prepared on AWS before it ends, so it gets time for that. On Windows stopping it is
      // a kill, so it first gets the time to react to the Ctrl+C the console already sent it.
      if (process.platform !== 'win32') deploymentToStop.cancel();
      await settledWithin(deploymentToStop.finished, DEPLOY_STOP_TIMEOUT_MS);
      deploymentToStop.cancel();
    }
    // The session summary goes out as the session ends, when the outcome is known. Categories
    // and counts only — see `initTelemetryEvent` for the rule and its reasons.
    await openedFolder?.close?.();
    await reportInitTelemetry(session.server.current(), {
      presentation: 'browser',
      problems: session.server.problems(),
      ...(analysisMs === undefined ? {} : { analysisDurationMs: analysisMs }),
      ...(deployMs === undefined ? {} : { deployDurationMs: deployMs }),
      ...(agentWasSkipped ? { agentSkipped: true } : {})
    });
    await session.close();
  };

  // No `result`: nothing has been read yet. The wizard owns the run from here, and its outcome lives
  // in the session the caller holds open.
  return {
    presentation,
    ...(agent === undefined ? {} : { agent }),
    wizardUrl: session.server.url,
    wizardServer: session.server,
    whenClosedItself: Promise.race([openedFolderEnded, session.server.whenClosed]).then((reason) => {
      if (reason === undefined) return;
      if (reason === 'idle') {
        say('The wizard closed after 30 minutes of inactivity.');
      } else {
        // An explicit close is already being handled by whoever asked for it; resolving here too
        // would have the caller end a session that is ending. Stay quiet forever instead.
        return new Promise<void>(() => {});
      }
    }),
    ending: () => {
      if (openedFolder !== undefined) return openedFolder.ending!();
      // From here on a deploy that ends was cut short: Ctrl+C reaches its process at the same moment as this one.
      closing = true;
      const state = session.server.current();
      return {
        ...wizardEnding({
          state,
          cli: cliCommand(),
          deployProgress,
          isFirstDeploy,
          savedSecrets: [...savedSecrets],
          ...directoryOption,
          createdStack: createdStacks.has(`${state.deployment?.stage} ${state.deployment?.region}`)
        }),
        stopsDeploy: activeDeploy !== undefined
      };
    },
    close: () => (closed ??= close())
  };
};

/** How long Ctrl+C waits for a running deploy to clean up after itself. */
const DEPLOY_STOP_TIMEOUT_MS = 15_000;

const settledWithin = async (work: Promise<unknown>, timeoutMs: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work.then(
      () => undefined,
      () => undefined
    ),
    new Promise<void>((resolveTimeout) => {
      timer = setTimeout(resolveTimeout, timeoutMs);
    })
  ]);
  clearTimeout(timer);
};
