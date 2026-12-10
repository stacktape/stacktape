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
import { dirname, join, resolve } from 'node:path';
import { detectAgents, type DetectedAgent } from './agent/detect';
import { modelFlagFor, modelsFor } from './agent/models';
import { getStacktapeVersion } from '@utils/versioning';
import { detectRepository } from './cicd/detect-host';
import { writePipeline } from './cicd/write-pipeline';
import { CODING_AGENT_IDS, getCodingAgent, type CodingAgentId } from '@domain-services/coding-agent-setup/agents';
import { setUpCodingAgents } from '@domain-services/coding-agent-setup/setup';
import { isAwsCliInstalled, startAwsSsoLogin } from './deploy/aws-sso-login';
import { resolveAwsIdentity } from './deploy/credentials';
import { findExistingSecrets } from './deploy/find-secrets';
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
import { runGreenfieldMission, type AgentRunner, type GreenfieldResult } from './missions/greenfield';
import { projectNameFor } from './project-name';
import { createRailpackPlanner } from './railpack-planner';
import { runRepairMission } from './missions/repair';
import type { InfrastructureMode } from '@stacktape/config-inference/compose/modes';
import type { DeploymentPreferences } from '@stacktape/config-inference/compose/preferences';
import type { WizardAgentOption } from './server/wizard-server';
import type { WizardSignInDependencies } from './server/wizard-sign-in';
import { startWizardSession, toTimelineEntry } from './server/wizard-session';
import { SUPPORTED_AWS_REGIONS } from '@stacktape/config/aws-regions';
import { DEFAULT_PRICING_REGION, estimateMonthlyCost, PRICE_UNAVAILABLE } from './pricing';
import { reportInitTelemetry } from './telemetry';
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
  onOutput?: (line: string) => void;
};

/**
 * Which installed agent to drive.
 *
 * `detectAgents` already returns them best-first, so this is just "the first one that can actually
 * be driven as a session". Copilot is detected but not yet drivable, and picking it because it
 * happens to be installed would be worse than not offering it.
 */
export const chooseAgent = (
  available: readonly DetectedAgent[],
  requested: 'auto' | 'claude-code' | 'codex' | 'none' = 'auto'
): DetectedAgent | undefined => {
  if (requested === 'none') return undefined;
  const drivable = available.filter((agent) => agent.id === 'claude-code' || agent.id === 'codex');
  return requested === 'auto' ? drivable[0] : drivable.find((agent) => agent.id === requested);
};

/** How each agent is described on the first screen. Ours to write, like every other word the wizard says. */
const AGENT_COPY: Readonly<Record<string, { label: string; description: string }>> = {
  'claude-code': {
    label: 'Claude Code',
    description: 'Reads your code locally, on your Claude plan'
  },
  codex: {
    label: 'Codex',
    description: 'Reads your code locally, on your Codex plan'
  }
};

/**
 * The ways this project can be read, as the first screen offers them: the agents on this machine, then working
 * without one, then the agents Stacktape can drive that are not installed (so the page can say what else there is).
 *
 * Working without an agent is a real option rather than a fallback: it reads nothing but the files
 * the probes already look at, costs nothing, and produces a configuration that leans on defaults
 * more often. Someone who does not want an agent near their code should be able to say so.
 */
export const agentOptions = (
  available: readonly DetectedAgent[],
  recommended: DetectedAgent | undefined
): WizardAgentOption[] => [
  ...available
    .filter((entry) => AGENT_COPY[entry.id] !== undefined)
    .map((entry) => ({
      id: entry.id,
      label: AGENT_COPY[entry.id]!.label,
      version: entry.version,
      description: AGENT_COPY[entry.id]!.description,
      models: modelsFor(entry.id).map(({ id, label, description }) => ({ id, label, description })),
      ...(entry.id === recommended?.id ? { recommended: true } : {})
    })),
  {
    id: 'none',
    label: 'Stacktape, without AI',
    description: 'Reads only manifests and config files',
    models: [{ id: 'default', label: 'No model', description: 'Nothing is sent to a model.' }],
    ...(recommended === undefined ? { recommended: true } : {})
  },
  ...Object.entries(AGENT_COPY)
    .filter(([id]) => !available.some((entry) => entry.id === id))
    .map(([id, copy]) => ({
      id,
      label: copy.label,
      description: 'Not installed on this machine',
      models: [],
      installed: false as const
    }))
];

/** Said in both presentations, so "Using claude-code" is never left implying that the agent read the code. */
const AGENT_SKIPPED_NOTE = 'The scan answered everything — your agent was not needed, and no tokens were spent.';

/** Whether opening a browser is plausible. Honest rather than clever: if in doubt, use the terminal. */
export const canOpenBrowser = (env: NodeJS.ProcessEnv = process.env): boolean => {
  // Asking for the terminal is `--headless`; this function only answers whether a browser is even
  // possible here. Every CI system sets one of these, and none of them has anyone looking at a screen.
  if (env.CI !== undefined || env.GITHUB_ACTIONS !== undefined || env.BUILDKITE !== undefined) return false;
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
  /** Present only for the browser presentation; the caller keeps the process alive while it is open. */
  wizardUrl?: string;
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

/** Why the new config declares this region, as the end of a sentence. */
export const describeRegionChoice = (
  region: string,
  machineRegion: string | undefined,
  source: MachineRegionSource | undefined
): string => {
  if (machineRegion === undefined || source === undefined) {
    return `${region}, Stacktape's default, because no AWS region is configured on this machine`;
  }
  if (machineRegion !== region) {
    return `${region}, Stacktape's default, because Stacktape does not deploy to ${machineRegion}`;
  }
  if (source.kind === 'aws-profile') return `${region}, the region of your AWS profile "${source.profile}"`;
  if (source.kind === 'environment') return `${region}, from ${source.variable}`;
  return `${region}, your default region from \`stacktape defaults\``;
};

export const regionForNewConfig = (machineRegion: string | undefined): string =>
  machineRegion !== undefined && (SUPPORTED_AWS_REGIONS as readonly string[]).includes(machineRegion)
    ? machineRegion
    : DEFAULT_PRICING_REGION;

export const runInit = async (options: InitOptions = {}): Promise<InitOutcome> => {
  const repositoryRoot = resolve(options.repositoryRoot ?? process.cwd());
  const projectName = options.projectName ?? (await projectNameFor(repositoryRoot));
  const say = options.onOutput ?? (() => {});

  const requested = options.codingAgent ?? 'auto';
  const available = requested === 'none' ? [] : await (options.detect ?? detectAgents)();
  const agent = chooseAgent(available, requested);

  if (agent === undefined && requested !== 'auto' && requested !== 'none') {
    // Asked for by name and not there. Falling back to something else would be doing a different
    // thing than was requested, quietly, and charging someone's subscription for it.
    throw new Error(`--coding-agent ${requested} was requested, but it is not installed.`);
  }

  const presentation: InitPresentation = options.presentation ?? (canOpenBrowser() ? 'browser' : 'terminal');

  // Only in the terminal. In the browser the agent is the user's to choose on the first screen, and
  // announcing one here would be announcing a decision they have not made.
  if (presentation === 'terminal') {
    if (agent === undefined && requested !== 'none') {
      // Not an error. The probes alone produce a usable configuration with more questions attached,
      // which is a worse answer than a reviewed one and a far better one than refusing to start.
      say(
        'No coding agent found. Reading your project without one — install Claude Code or Codex for a better result.'
      );
    } else if (agent !== undefined) {
      say(
        `Using ${agent.id} (${agent.version}). Your code is read by your own subscription; it is not sent to Stacktape.`
      );
    }
  }

  const timeline: Array<{ kind: string; label: string }> = [];

  /** The runner for one chosen agent, or none at all — probes only, which is a valid choice. */
  const runnerFor = (chosen: DetectedAgent | undefined, model: string | undefined): AgentRunner | undefined =>
    chosen === undefined
      ? undefined
      : (input, hooks) =>
          (options.runSession ?? runAgentSessionWithRetry)(input, hooks, {
            provider: chosen.id as 'claude-code' | 'codex',
            executable: chosen.executable,
            ...(model === undefined ? {} : { model })
          });

  const mode = options.mode;

  const runMission = (runAgent: AgentRunner | undefined, onEvent: (event: AgentEvent) => void) =>
    runGreenfieldMission({
      repositoryRoot,
      projectName,
      ...(mode === undefined ? {} : { mode }),
      ...(options.preferences === undefined ? {} : { preferences: options.preferences }),
      onEvent,
      // The container builder answers what the repository and the convention table could not; the
      // eval harness deliberately runs without it so the baseline never depends on a binary.
      planner: createRailpackPlanner(repositoryRoot),
      ...(runAgent === undefined ? {} : { runAgent })
    });

  if (presentation === 'terminal') {
    const result = await runMission(runnerFor(agent, undefined), (event) => {
      const entry = toTimelineEntry(event);
      if (entry === undefined) return;
      timeline.push(entry);
      say(`  ${entry.kind === 'tool' ? '→' : ' '} ${entry.label}`);
    });
    if (result.agentSkipped === true) say(`  ${AGENT_SKIPPED_NOTE}`);
    for (const line of describeResult(result)) say(line);

    // Priced after the resource list is on screen, because the first price download can be a network call in a
    // command that otherwise needs nothing. No answer means no line, not an error.
    // The file declares where the project deploys: the region this machine's AWS environment names, otherwise the
    // one prices use. The price describes that same file and region.
    const region = regionForNewConfig(options.machineRegion);
    const price = await (options.estimateCost ?? estimateMonthlyCost)(
      renderYaml(result.composition, { region }),
      region
    );
    if (price !== undefined) {
      say('');
      const unpriced = Object.entries(price.byResource)
        .filter(([, label]) => label === PRICE_UNAVAILABLE)
        .map(([name]) => name);
      say(`About ${price.monthly} in ${price.region}, for what is in this file.`);
      if (unpriced.length) say(`No price for ${unpriced.join(', ')}.`);
    }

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
    say(
      configFile.existingPath === undefined
        ? `\nWrote ${configFile.path}`
        : `\n${configFile.existingPath} was already here and has not been touched.\nWrote ${configFile.path} beside it — deploy it with \`--config ${configFile.filename}\`, or merge it in yourself.`
    );
    say(
      `It deploys project ${projectName} to ${describeRegionChoice(region, options.machineRegion, options.machineRegionSource)}. Change \`region\` in ${configFile.filename} to deploy elsewhere.`
    );
    for (const line of describeDevDependency(configFile)) say(line);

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

    return { presentation, ...(agent === undefined ? {} : { agent }), result: result, configFile };
  }

  const bundle = options.wizardBundle ?? findWizardBundle();
  if (bundle === undefined) {
    // Says so rather than serving a blank page. A wizard that loads nothing and explains nothing is
    // the worst of the three outcomes here; the other two are a working wizard and a clear reason.
    say('The wizard interface has not been built. Run `pnpm --filter @stacktape/init-ui build`, or use --headless.');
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
  /** The child must not outlive an explicit Ctrl+C/termination of the wizard. */
  let activeDeploy: DeployHandle | undefined;
  let activeTargetCheck: { controller: AbortController; finished: Promise<unknown> } | undefined;
  let agentWasSkipped = false;
  /** The AWS profile this session saved pasted keys as; a second save corrects the first. */
  let savedAwsProfile: string | undefined;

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
    consoleUrl: new URL(stacktapeConsoleUrl()).origin,
    cliCommand: cliCommand(),
    agents: agentOptions(available, agent),
    ...(mode === undefined ? {} : { mode }),
    ...(options.preferences === undefined ? {} : { preferences: options.preferences }),
    timeline,
    start: async (choice, onProgress) => {
      const chosen = available.find((entry) => entry.id === choice.agentId);
      // Remembered for the repair loop: a failed deploy is investigated by the same agent and
      // model the user picked for the scan, not by whichever agent we happen to rank best.
      activeChoice = { ...(chosen === undefined ? {} : { agent: chosen }), modelId: choice.modelId };
      const analysisStartedAt = Date.now();
      analysisMs = undefined;
      say(
        chosen === undefined
          ? '\nReading your project without a coding agent.'
          : `\nReading your project with ${chosen.id} (${choice.modelId}). Your code is read by your own subscription; it is not sent to Stacktape.`
      );
      const result = await runMission(
        runnerFor(chosen, chosen === undefined ? undefined : modelFlagFor(chosen.id, choice.modelId)),
        (event) => {
          const entry = toTimelineEntry(event);
          if (entry === undefined) return;
          onProgress(entry);
          say(`  ${entry.kind === 'tool' ? '→' : ' '} ${entry.label}`);
        }
      );
      analysisMs = Date.now() - analysisStartedAt;
      if (result.agentSkipped === true) {
        agentWasSkipped = true;
        say(`  ${AGENT_SKIPPED_NOTE}`);
        onProgress({ kind: 'note', label: AGENT_SKIPPED_NOTE });
      }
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
      for (const line of describeDevDependency(written)) say(line);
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
            say(`\nThat deploy failed. Asking ${repairAgent.id} what we got wrong about your project.`);
            const repaired = await runRepairMission({
              repositoryRoot,
              projectName,
              facts,
              decisions,
              preferences,
              failure,
              runAgent: runnerFor(repairAgent, repairModel),
              onEvent: (event) => {
                const entry = toTimelineEntry(event);
                if (entry === undefined) return;
                onProgress(entry);
                say(`  ${entry.kind === 'tool' ? '→' : ' '} ${entry.label}`);
              }
            });
            say(
              repaired.changed
                ? '  Found something. Rewriting the configuration and trying again.'
                : '  Nothing to change. Stopping here rather than repeating the same deploy.'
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
    stacktapeAccount: () => resolveStacktapeAccount(),
    ...(options.signIn === undefined ? {} : { signIn: options.signIn, connectConsole: () => connectConsole() }),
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
            say(`\nWrote ${written.path}`);
            return {
              filename: written.filename,
              host: written.host,
              authSummary: written.authSummary,
              requiredSecrets: written.requiredSecrets,
              ...(written.existingPath === undefined ? {} : { existingPath: written.existingPath })
            };
          }
        }),
    codingAgentSetup: {
      describe: (agentId) =>
        isCodingAgentId(agentId)
          ? { label: getCodingAgent(agentId).label, command: `${cliCommand()} mcp add --coding-agents ${agentId}` }
          : undefined,
      setUp: async (agentId) => {
        if (!isCodingAgentId(agentId)) return { ok: false, detail: 'This agent cannot be connected to Stacktape.' };
        const agent = getCodingAgent(agentId);
        const { agents, connectionCheck, projectEntries } = await setUpCodingAgents({
          agents: [agent],
          cwd: repositoryRoot
        });
        const [outcome] = agents;
        if (!outcome.ok) return { ok: false, detail: `${outcome.error} To set it up by hand: ${outcome.manualSetup}` };
        if (connectionCheck && !connectionCheck.ok) {
          return { ok: false, detail: `The Stacktape MCP server did not start: ${connectionCheck.reason}` };
        }
        // Set up for the user, but this project's own entry still wins here: say what to remove, then try again.
        const [override] = projectEntries;
        if (override) {
          return {
            ok: false,
            detail: override.removeCommand
              ? `${agent.label} is set up, but in this project it still uses an older Stacktape entry. Remove it with \`${override.removeCommand}\` in this folder, then try again.`
              : `${agent.label} is set up, but in this project it uses the Stacktape entry in ${override.location} instead. Remove that entry unless your team relies on it, then try again.`
          };
        }
        say(`\nConnected ${agent.label} to Stacktape.`);
        const reload = `${agent.reloadHint[0].toUpperCase()}${agent.reloadHint.slice(1)} to load it.`;
        return {
          ok: true,
          detail: outcome.server?.change === 'unchanged' ? `It was already set up and works. ${reload}` : reload
        };
      }
    },
    inspectDeployTarget: async ({ configFile, stage, region, profile }) => {
      const controller = new AbortController();
      const finished = inspectDeployTarget({
        request: {
          repositoryRoot,
          configPath: configFile.filename,
          projectName,
          stage,
          region,
          ...(profile === undefined ? {} : { profile }),
          ...(options.awsAccount === undefined ? {} : { awsAccount: options.awsAccount })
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
      keepPartialProgress,
      targetExpectation,
      urlResourceNames,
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
        ...(profile === undefined ? {} : { profile }),
        ...(options.awsAccount === undefined ? {} : { awsAccount: options.awsAccount }),
        ...(targetExpectation === undefined ? {} : { targetExpectation }),
        ...(keepPartialProgress === true ? { keepPartialProgress: true } : {})
      };
      onCommand(deployCommandLine(deployRequest));
      say(`\nDeploying ${projectName} to ${region}, stage ${stage}. This creates real AWS resources.`);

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
                    message: 'The deploy child emitted more than one terminal result.'
                  };
          }
          onEvent(event);
        },
        onLine
      });
      activeDeploy = handle;

      const exitCode = await handle.finished;
      if (activeDeploy === handle) activeDeploy = undefined;
      deployMs = Date.now() - deployStartedAt;
      say(exitCode === 0 ? 'Deploy finished.' : `Deploy failed (exit code ${exitCode}).`);
      const outcome =
        reported ??
        ({
          ok: exitCode === 0,
          code: exitCode === 0 ? 'OK' : 'DEPLOY_FAILED',
          message:
            exitCode === 0 ? 'Deployed.' : 'The deploy stopped without saying why. The output below is what it printed.'
        } as const);
      if (!outcome.ok) return outcome;

      const urls = (
        await Promise.all(
          urlResourceNames.map(async (resourceName) => {
            const url = await readResourceUrl({
              request: {
                projectName,
                stage,
                region,
                resourceName,
                ...(profile === undefined ? {} : { profile }),
                ...(options.awsAccount === undefined ? {} : { awsAccount: options.awsAccount })
              }
            });
            return url === undefined ? undefined : { resourceName, url };
          })
        )
      ).filter((entry) => entry !== undefined);
      // Two resources behind one address (a site and its API on one domain) are one row that names both.
      const byUrl = new Map<string, string[]>();
      for (const { resourceName, url } of urls) byUrl.set(url, [...(byUrl.get(url) ?? []), resourceName]);
      return { ...outcome, urls: [...byUrl].map(([url, names]) => ({ resourceName: names.join(' and '), url })) };
    },
    ...(bundle === undefined ? {} : { staticRoot: bundle }),
    ...(configSchemaPath === undefined ? {} : { configSchemaPath }),
    // The CloudFormation view: this CLI compiles each template in a child of its own, offline.
    templatePreview: (request) => compileTemplatePreview(request, resolveSelfCommand()),
    setSecret: ({ name, value, region, replace, profile }) =>
      setSecretWithCli({
        name,
        value,
        region,
        replace,
        ...((profile ?? options.awsProfile) === undefined ? {} : { profile: profile ?? options.awsProfile }),
        ...(options.awsAccount === undefined ? {} : { awsAccount: options.awsAccount })
      }),
    // A connected account (`--aws-account`) is reached through Stacktape's own credentials, which this does not have.
    ...(options.awsAccount === undefined
      ? {
          findSecrets: ({ names, region, profile }) =>
            findExistingSecrets({
              names,
              region,
              ...((profile ?? options.awsProfile) === undefined ? {} : { profile: profile ?? options.awsProfile })
            })
        }
      : {}),
    signInToAws: ({ profile, onPrompt }) => startAwsSsoLogin({ profile, onPrompt }),
    awsCliInstalled: () => isAwsCliInstalled(),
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
      say(`\nSaved AWS access keys as profile ${profile}.`);
      return { ok: true, profile, detail: `Saved as AWS profile ${profile} in ~/.aws/credentials.` };
    },
    ...(await (async () => {
      const apps = await findNearbyApps(repositoryRoot);
      return {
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

  // Printed before the browser is asked to open, so the address is on screen whether or not that
  // works, and whatever the browser does with the window.
  say(`\nThe wizard is running on your machine at ${session.server.url}`);
  say(
    options.openBrowser === undefined
      ? 'Open that address in your browser. The link works once, for this session.'
      : 'Opening that address in your browser. The link works once, for this session.'
  );
  say('Leave this command running while you use the wizard, and press Ctrl+C when you are done.');
  await (options.openBrowser ?? (async () => {}))(session.server.url).catch(() => {
    // A browser that will not open is not a failure — the URL is printed above.
  });

  // No `result`: nothing has been read yet. The wizard owns the run from here, and its outcome lives
  // in the session the caller holds open.
  return {
    presentation,
    ...(agent === undefined ? {} : { agent }),
    wizardUrl: session.server.url,
    whenClosedItself: session.server.whenClosed.then((reason) => {
      if (reason === 'idle') {
        say('The wizard closed after half an hour with nothing happening. Run stacktape init to start again.');
      } else {
        // An explicit close is already being handled by whoever asked for it; resolving here too
        // would have the caller end a session that is ending. Stay quiet forever instead.
        return new Promise<void>(() => {});
      }
    }),
    close: async () => {
      const targetCheckToStop = activeTargetCheck;
      if (targetCheckToStop !== undefined) {
        targetCheckToStop.controller.abort();
        await Promise.race([
          targetCheckToStop.finished.then(() => undefined),
          new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 2_000))
        ]);
      }
      const deploymentToStop = activeDeploy;
      if (deploymentToStop !== undefined) {
        deploymentToStop.cancel();
        // Give the child a short chance to close its streams so the command does not leave a CLI
        // process behind. Shutdown still completes if a platform refuses to reap it promptly.
        await Promise.race([
          deploymentToStop.finished.then(() => undefined),
          new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 2_000))
        ]);
      }
      // The session summary goes out as the session ends, when the outcome is known. Categories
      // and counts only — see `initTelemetryEvent` for the rule and its reasons.
      await reportInitTelemetry(session.server.current(), {
        presentation: 'browser',
        ...(analysisMs === undefined ? {} : { analysisDurationMs: analysisMs }),
        ...(deployMs === undefined ? {} : { deployDurationMs: deployMs }),
        ...(agentWasSkipped ? { agentSkipped: true } : {})
      });
      await session.close();
    }
  };
};

/** What init changed in `package.json` for a TypeScript config, and the one command the user still has to run. */
const describeDevDependency = ({ devDependency }: WriteConfigResult): string[] =>
  devDependency === undefined
    ? []
    : [
        devDependency.previousVersion === undefined
          ? `Added ${devDependency.specifier} to devDependencies in package.json: stacktape.ts imports its resource classes from it.`
          : `Changed stacktape in package.json from ${devDependency.previousVersion} to ${devDependency.specifier}, the version that wrote stacktape.ts.`,
        `Run \`${devDependency.installCommand}\` before deploying.`
      ];

/**
 * The terminal presentation.
 *
 * Says the same things the wizard says, in the order the wizard says them: what was found, what was
 * decided on the user's behalf, and what is unfinished. It is deliberately not a progress display —
 * by the time this runs, the work is done.
 */
export const describeResult = (result: GreenfieldResult): string[] => {
  const lines: string[] = [];
  const resources = Object.entries(result.composition.config.resources);

  if (result.agent !== undefined && result.agent.stopReason !== 'complete') {
    lines.push('The coding agent could not finish, so this result uses file scans only.');
    if (result.agent.errorMessage !== undefined) lines.push(`  ${result.agent.errorMessage.trim()}`);
  }

  if (resources.length === 0) {
    lines.push('Nothing here needs deploying yet.');
    // An import that left everything out says why; without these lines a run would end with no reason at all.
    if (result.composition.gaps.length > 0) {
      lines.push('', 'Before you deploy:');
      for (const gap of result.composition.gaps) lines.push(`  ! ${gap.message}`);
    }
    return lines;
  }

  lines.push('', `Found ${resources.length} ${resources.length === 1 ? 'resource' : 'resources'}:`);
  for (const [name, resource] of resources) {
    const reason = result.composition.provenance[name]?.reason;
    lines.push(`  ${name}  ${resource.type}`);
    if (reason !== undefined) lines.push(`      ${reason}`);
  }

  // Gaps first, and above the decisions: these are the things that will stop the deploy working,
  // and burying them under a list of what we chose is how a warning gets read as a footnote.
  if (result.composition.gaps.length > 0) {
    lines.push('', 'Before you deploy:');
    for (const gap of result.composition.gaps) lines.push(`  ! ${gap.message}`);
  }

  // The wizard lists these next to the gaps; without them here, a headless run never mentions them.
  const unset = result.composition.unsetSettings;
  if (unset.length > 0) {
    lines.push(
      '',
      "Your code reads these with no fallback, and nothing sets them. If your app needs one to start, add it to that resource's environment:"
    );
    for (const setting of unset) lines.push(`  - ${setting.resourceName}: ${setting.variableName}`);
  }

  const notable = result.composition.assumptions.filter((assumption) => assumption.notable);
  if (notable.length > 0) {
    lines.push('', 'Decided for you, and worth a look:');
    // The kind and the value rather than a rendered sentence: the wording lives in the wizard, and
    // a second copy of it here would be a second copy to keep honest.
    for (const assumption of notable) lines.push(`  - ${assumption.kind}: ${assumption.chosen}`);
    lines.push('', 'Run without --headless to change any of them in the browser.');
  }

  return lines;
};
