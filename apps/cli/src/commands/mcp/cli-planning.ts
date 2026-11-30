import { publicCommandName, publicCommandLine } from '../../config/cli/public-names';
import { isAbsolute, relative, resolve } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  type InputRequiredResult,
  type ServerContext
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { StacktapeCommand } from '../../config/cli/commands';
import {
  describeCliCommand,
  findStacktapePackageScript,
  getPackageScriptLocation,
  getRawStacktapeCredentialArgNames,
  normalizeCliArgsForCommand,
  normalizeCliArgs,
  prepareCliRun,
  type CliCommandSafety,
  type MatchedStacktapePackageScript
} from './cli-command-tools';
import { scanStacktapeProject } from './project-scan';
import { readCommandProjectSettings } from '@domain-services/config-manager/project-settings';
import { maskSensitiveValues, type ToolOutput } from './tool-output';

const CLI_CREDENTIAL_GUIDANCE = {
  planRequiresCredentials: false,
  doNotDiscoverCredentials: true,
  message:
    'This MCP server reuses the Stacktape CLI authentication state; it is not a separate identity provider. Planning does not require Stacktape credentials. If execution later fails because the Console sign-in is missing or no longer valid, offer stacktape_sign_in, or ask the user to run stacktape login in their own terminal. In CI, tell them to configure a dedicated STACKTAPE_API_KEY secret outside this conversation. Never ask the user to paste an API key into chat, never read ~/.stacktape, ~/.aws, ~/.ssh, or persisted credential files, and never inline API keys or tokens into shell commands or MCP arguments.'
};

const DESTRUCTIVE_CONFIRMATION_TTL_SECONDS = 120;
const DESTRUCTIVE_CONFIRMATION_INPUT_KEY = 'stacktapeDestructiveConfirmation';
const DESTRUCTIVE_CONFIRMATION_SCHEMA = z.object({ confirm: z.boolean() });

type DestructiveConfirmationState = {
  kind: 'stacktape-destructive-confirmation';
  nonce: string;
  commandDigest: string;
  expiresAt: number;
};

const destructiveConfirmationCodec = createRequestStateCodec<DestructiveConfirmationState>({
  key: randomBytes(32),
  ttlSeconds: DESTRUCTIVE_CONFIRMATION_TTL_SECONDS,
  bind: (ctx) => ctx.mcpReq.method
});

const consumedDestructiveConfirmations = new Map<string, number>();

export const verifyDestructiveConfirmationState = destructiveConfirmationCodec.verify;

/** Arguments whose value is a secret. Tool output masks them, so a plan never repeats them as something to run. */
const SECRET_ARG = /secretValue|password|token|credential|privateKey/i;

/** The command line of a plan, without its secret arguments: in a terminal, `secret set` then asks for the value. */
const buildShellCommand = (command: string, args: Record<string, unknown>): string =>
  publicCommandLine(
    command,
    Object.fromEntries(
      Object.entries(args).filter(
        ([key, value]) => !(key === 'currentWorkingDirectory' && value === '.') && !SECRET_ARG.test(key)
      )
    )
  );

const getStacktapeTargetSummary = (args: Record<string, unknown>): string => {
  const targetParts = [
    typeof args.projectName === 'string' ? `projectName=${args.projectName}` : undefined,
    typeof args.stage === 'string' ? `stage=${args.stage}` : undefined,
    typeof args.region === 'string' ? `region=${args.region}` : undefined,
    typeof args.awsAccount === 'string' ? `awsAccount=${args.awsAccount}` : undefined,
    typeof args.configPath === 'string' ? `configPath=${args.configPath}` : undefined,
    typeof args.currentWorkingDirectory === 'string'
      ? `currentWorkingDirectory=${args.currentWorkingDirectory}`
      : undefined,
    typeof args.secretName === 'string' ? `secretName=${args.secretName}` : undefined,
    typeof args.resourceName === 'string' ? `resourceName=${args.resourceName}` : undefined,
    typeof args.operation === 'string' ? `operation=${args.operation}` : undefined,
    typeof args.sql === 'string' ? `sql=${JSON.stringify(args.sql)}` : undefined
  ].filter(Boolean);

  return targetParts.length > 0 ? targetParts.join(', ') : 'target args not fully specified';
};

const canonicalizeForDigest = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizeForDigest);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalizeForDigest(item)])
  );
};

const buildDestructiveCommandDigest = ({
  command,
  args,
  cwd
}: {
  command: string;
  args: Record<string, unknown>;
  cwd: string;
}): string =>
  createHash('sha256')
    .update(JSON.stringify(canonicalizeForDigest({ command, args, cwd })))
    .digest('hex');

type ElicitationCapabilities = { elicitation?: { form?: unknown; url?: unknown } } | undefined;

// A 2026-07-28 client declares capabilities on every request; a 2025-era client declares them once in `initialize`,
// and the SDK turns our input-required result into an `elicitation/create` request on that connection. Before the
// form/URL split, `elicitation: {}` meant form elicitation.
const clientSupportsFormElicitation = ({
  ctx,
  initializeCapabilities
}: {
  ctx: ServerContext;
  initializeCapabilities?: ElicitationCapabilities;
}): boolean => {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const envelopeCapabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as ElicitationCapabilities;
  if (envelopeCapabilities) return Boolean(envelopeCapabilities.elicitation?.form);
  const elicitation = initializeCapabilities?.elicitation;
  if (!elicitation) return false;
  return Boolean(elicitation.form) || elicitation.url === undefined;
};

const sweepConsumedDestructiveConfirmations = (now: number) => {
  for (const [nonce, expiresAt] of consumedDestructiveConfirmations) {
    if (expiresAt <= now) consumedDestructiveConfirmations.delete(nonce);
  }
};

const buildDestructiveConfirmationUnavailable = ({
  command,
  args,
  reason
}: {
  command: string;
  args: Record<string, unknown>;
  reason?: string;
}): ToolOutput => ({
  ok: false,
  code: 'USER_CONFIRMATION_REQUIRED',
  message:
    reason ||
    `Refusing to execute destructive Stacktape command ${publicCommandName(command)} because direct user confirmation is required.`,
  data: {
    command,
    args: maskSensitiveValues(args),
    safety: 'destructive',
    target: getStacktapeTargetSummary(args)
  },
  nextActions: [
    `Do not retry stacktape_cli action=run for ${publicCommandName(command)} without a fresh direct confirmation from the user.`,
    'Use an MCP client that supports form elicitation, or ask the user to run the planned shell command in their own terminal.'
  ]
});

export const requestDestructiveExecutionConfirmation = async ({
  ctx,
  initializeCapabilities,
  command,
  args,
  cwd
}: {
  ctx: ServerContext;
  initializeCapabilities?: ElicitationCapabilities;
  command: string;
  args: Record<string, unknown>;
  cwd: string;
}): Promise<ToolOutput | InputRequiredResult | null> => {
  const now = Date.now();
  sweepConsumedDestructiveConfirmations(now);
  const commandDigest = buildDestructiveCommandDigest({ command, args, cwd });
  const state = ctx.mcpReq.requestState<DestructiveConfirmationState>();

  if (!state) {
    if (!clientSupportsFormElicitation({ ctx, initializeCapabilities })) {
      return buildDestructiveConfirmationUnavailable({
        command,
        args,
        reason: `Refusing to execute destructive Stacktape command ${publicCommandName(command)}: this MCP client does not support form elicitation for direct user confirmation.`
      });
    }

    const targetSummary = getStacktapeTargetSummary(args);
    const approvalState: DestructiveConfirmationState = {
      kind: 'stacktape-destructive-confirmation',
      nonce: randomUUID(),
      commandDigest,
      expiresAt: now + DESTRUCTIVE_CONFIRMATION_TTL_SECONDS * 1000
    };
    return inputRequired({
      requestState: await destructiveConfirmationCodec.mint(approvalState, ctx),
      inputRequests: {
        [DESTRUCTIVE_CONFIRMATION_INPUT_KEY]: inputRequired.elicit({
          message: `Confirm high-risk Stacktape command: ${publicCommandName(command)}\n\nTarget: ${targetSummary}\nProject folder: ${cwd}\n\nThis can delete data or irreversibly change infrastructure. Confirm only if you intend to execute this exact command now.`,
          requestedSchema: {
            type: 'object',
            properties: {
              confirm: {
                type: 'boolean',
                title: 'Execute destructive command',
                description: `I confirm that Stacktape should execute ${publicCommandName(command)} for: ${targetSummary}, from ${cwd}.`,
                default: false
              }
            },
            required: ['confirm']
          }
        })
      }
    });
  }

  if (
    state.kind !== 'stacktape-destructive-confirmation' ||
    typeof state.nonce !== 'string' ||
    state.commandDigest !== commandDigest ||
    state.expiresAt <= now
  ) {
    return buildDestructiveConfirmationUnavailable({
      command,
      args,
      reason: `Refusing to execute destructive Stacktape command ${publicCommandName(command)}: the confirmation does not match this exact command and target, or it has expired.`
    });
  }

  if (consumedDestructiveConfirmations.has(state.nonce)) {
    return buildDestructiveConfirmationUnavailable({
      command,
      args,
      reason: `Refusing to execute destructive Stacktape command ${publicCommandName(command)}: this confirmation has already been used.`
    });
  }

  consumedDestructiveConfirmations.set(state.nonce, state.expiresAt);
  const response = inputResponse(ctx.mcpReq.inputResponses, DESTRUCTIVE_CONFIRMATION_INPUT_KEY);
  const confirmation =
    response.kind === 'elicit' && response.action === 'accept'
      ? acceptedContent(ctx.mcpReq.inputResponses, DESTRUCTIVE_CONFIRMATION_INPUT_KEY, DESTRUCTIVE_CONFIRMATION_SCHEMA)
      : undefined;
  const confirmed = confirmation?.confirm === true;
  if (!confirmed) {
    return {
      ok: false,
      code: response.kind === 'elicit' ? 'USER_CONFIRMATION_DECLINED' : 'USER_CONFIRMATION_INVALID',
      message: `Destructive Stacktape command ${publicCommandName(command)} was not executed because the user did not confirm this exact operation.`,
      data: {
        command,
        args: maskSensitiveValues(args),
        safety: 'destructive',
        target: getStacktapeTargetSummary(args),
        confirmationAction: response.kind === 'elicit' ? response.action : 'missing-or-invalid'
      },
      nextActions: ['Do not retry execution unless the user explicitly asks again and completes a fresh confirmation.']
    };
  }

  return null;
};

export const summarizeScanForPlan = (scan: Awaited<ReturnType<typeof scanStacktapeProject>>) => ({
  cwd: scan.cwd,
  suggestedDefaults: scan.suggestedDefaults,
  selectedConfig: scan.primaryConfigCandidates[0]
    ? {
        path: scan.primaryConfigCandidates[0].path,
        directory: scan.primaryConfigCandidates[0].directory,
        format: scan.primaryConfigCandidates[0].format
      }
    : undefined,
  totalConfigCandidates: scan.totalConfigCandidates,
  omittedConfigCandidates: scan.omittedConfigCandidates
});

export const summarizeMatchedScriptForPlan = (matchedScriptData?: Record<string, unknown>) => {
  if (!matchedScriptData) return undefined;
  return {
    packageJsonPath: matchedScriptData.packageJsonPath,
    scriptName: matchedScriptData.scriptName,
    scriptCommand: matchedScriptData.scriptCommand,
    parsedCommand: matchedScriptData.parsedCommand,
    matchKind: matchedScriptData.matchKind,
    usedParsedArgs: matchedScriptData.usedParsedArgs,
    droppedParsedArgs: matchedScriptData.droppedParsedArgs
  };
};

const LOCATION_ARGS = new Set(['configPath', 'currentWorkingDirectory']);

/** The config and directory a request names, absolute, the way the CLI resolves them from `scanDirectory`. */
export const getRequestedLocation = (
  scanDirectory: string,
  args: Record<string, unknown>
): { configPath?: string; directory?: string } => {
  const directory =
    typeof args.currentWorkingDirectory === 'string' ? resolve(scanDirectory, args.currentWorkingDirectory) : undefined;
  return {
    ...(directory ? { directory } : {}),
    ...(typeof args.configPath === 'string' ? { configPath: resolve(directory ?? scanDirectory, args.configPath) } : {})
  };
};

/**
 * The config and directory a plan adds to the ones a request names. They come from one source, so a requested config
 * is never resolved from another project's directory: a config path alone runs from the request's directory, a
 * directory alone uses the config in it, and without either the matched package script's location or the scan's
 * preferred config applies.
 */
export const inferPlanLocation = ({
  scan,
  location,
  script
}: {
  scan: Awaited<ReturnType<typeof scanStacktapeProject>>;
  location: { configPath?: string; directory?: string };
  script?: MatchedStacktapePackageScript;
}): { configPath?: string; currentWorkingDirectory?: string } => {
  const configIn = (directory: string) => {
    const config = scan.configCandidates.find((candidate) => resolve(scan.cwd, candidate.directory) === directory);
    // Several configs the CLI would find there: the CLI asks the user to choose one, and so does the plan.
    if (config?.ambiguous) return undefined;
    return config && relative(directory, resolve(scan.cwd, config.path)).replaceAll('\\', '/');
  };
  if (location.configPath) return location.directory ? {} : { currentWorkingDirectory: scan.cwd };
  if (location.directory) {
    const configPath = configIn(location.directory);
    return configPath ? { configPath } : {};
  }
  if (script) {
    const { directory } = getPackageScriptLocation(script, scan.cwd);
    // A script without --config-path uses the config in its directory.
    const configPath =
      typeof script.parsedArgs.configPath === 'string' ? script.parsedArgs.configPath : configIn(directory);
    return { currentWorkingDirectory: directory, ...(configPath ? { configPath } : {}) };
  }
  return {
    ...(scan.suggestedDefaults.currentWorkingDirectory
      ? { currentWorkingDirectory: resolve(scan.cwd, scan.suggestedDefaults.currentWorkingDirectory) }
      : {}),
    ...(scan.suggestedDefaults.configPath ? { configPath: scan.suggestedDefaults.configPath } : {})
  };
};

type ConvenienceArgs = {
  stage?: string;
  region?: string;
  projectName?: string;
  awsAccount?: string;
  configPath?: string;
  currentWorkingDirectory?: string;
  fullDeploy?: boolean;
  resourceName?: string;
  scriptName?: string;
  secretName?: string;
  secretValue?: string;
  secretFile?: string;
};

// stacktape_cli takes the common arguments at the top level too; agents put them there as often as in `args`.
const pickConvenienceArgs = (values: ConvenienceArgs) =>
  normalizeCliArgs(Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)));

const findProjectScript = ({
  scan,
  command,
  args
}: {
  scan: Awaited<ReturnType<typeof scanStacktapeProject>>;
  command: StacktapeCommand;
  args: Record<string, unknown>;
}) => {
  const filter = {
    packageJsonFiles: scan.packageJsonFiles,
    projectName: typeof args.projectName === 'string' ? args.projectName : undefined,
    stage: typeof args.stage === 'string' ? args.stage : undefined,
    scanDirectory: scan.cwd,
    location: getRequestedLocation(scan.cwd, args)
  };
  return (
    findStacktapePackageScript({ ...filter, command }) || findStacktapePackageScript({ ...filter, command: 'deploy' })
  );
};

/**
 * Project settings the command will read from the config these arguments select, read statically: planning never
 * imports or runs project code. A config whose settings cannot be read is an error only for commands it would stop.
 */
export const readPlannedProjectSettings = async ({
  command,
  cwd,
  args
}: {
  command: string;
  cwd?: string;
  args: Record<string, unknown>;
}): Promise<{
  configPath?: string;
  settings: Readonly<Partial<Record<'projectName' | 'region', string>>>;
  error?: ToolOutput;
}> => {
  const description = describeCliCommand(command);
  if (!description) return { settings: {} };
  const read = await readCommandProjectSettings({
    command: description.canonicalCommand,
    cwd: resolve(cwd || process.cwd()),
    configPath: typeof args.configPath === 'string' ? args.configPath : undefined,
    currentWorkingDirectory: typeof args.currentWorkingDirectory === 'string' ? args.currentWorkingDirectory : undefined
  });
  return {
    ...(read.configPath ? { configPath: read.configPath } : {}),
    settings: read.settings,
    ...(read.error
      ? {
          error: {
            ok: false,
            code: 'VALIDATION_ERROR',
            message: read.error.message,
            data: { errorCode: read.error.code, configPath: read.configPath, ...read.error.data },
            nextActions:
              read.error.code === 'CONFIG_FILE_AMBIGUOUS'
                ? [
                    'Ask the user which config file this project uses, then pass it as args.configPath. Do not choose one yourself: each file can name another project, stage or region.'
                  ]
                : [
                    'Ask the user to fix the projectName/region settings in the Stacktape config, or pass both as explicit arguments.'
                  ]
          } satisfies ToolOutput
        }
      : {})
  };
};

/**
 * Arguments for action=run: `args` wins over the top-level convenience arguments. A project name or region the config
 * declares is left to the CLI, which reads it from the config; any other missing one comes from the project's
 * Stacktape package script, the way action=plan resolves them. The stage is never inferred: a project usually deploys
 * several, and reading the wrong one is worse than asking.
 */
export const resolveRunArgs = async ({
  command,
  cwd,
  args,
  convenienceArgs
}: {
  command: string;
  cwd?: string;
  args?: Record<string, unknown>;
  convenienceArgs: ConvenienceArgs;
}): Promise<Record<string, unknown>> => {
  const description = describeCliCommand(command);
  if (!description) return args || {};
  const allowedArgs = new Set(description.allowedArgs);
  const runArgs: Record<string, unknown> = {
    ...Object.fromEntries(
      Object.entries(pickConvenienceArgs(convenienceArgs)).filter(([argName]) => allowedArgs.has(argName))
    ),
    ...normalizeCliArgsForCommand(command, args || {})
  };
  const { settings } = await readPlannedProjectSettings({ command, cwd, args: runArgs });
  const missing = (['projectName', 'region'] as const).filter(
    (argName) => allowedArgs.has(argName) && runArgs[argName] === undefined && settings[argName] === undefined
  );
  if (missing.length === 0) return runArgs;
  const script = findProjectScript({
    scan: await scanStacktapeProject({ cwd, maxFiles: 10 }),
    command: description.canonicalCommand,
    args: runArgs
  });
  for (const argName of missing) {
    if (script?.parsedArgs[argName] !== undefined) runArgs[argName] = script.parsedArgs[argName];
  }
  return runArgs;
};

export const buildCliPlan = async ({
  command,
  cwd,
  args,
  stage,
  region,
  projectName,
  awsAccount,
  configPath,
  currentWorkingDirectory,
  fullDeploy,
  resourceName,
  scriptName,
  secretName,
  secretValue,
  secretFile
}: {
  command: string;
  cwd?: string;
  args?: Record<string, unknown>;
  stage?: string;
  region?: string;
  projectName?: string;
  awsAccount?: string;
  configPath?: string;
  currentWorkingDirectory?: string;
  fullDeploy?: boolean;
  resourceName?: string;
  scriptName?: string;
  secretName?: string;
  secretValue?: string;
  secretFile?: string;
}): Promise<ToolOutput> => {
  const description = describeCliCommand(command);
  if (!description) {
    return {
      ok: false,
      code: 'UNKNOWN_COMMAND',
      message: `Unknown Stacktape CLI command: ${publicCommandName(command)}`
    };
  }
  const canonicalCommand = description.canonicalCommand;

  const requestedRawCredentialArgs = getRawStacktapeCredentialArgNames(normalizeCliArgsForCommand(command, args || {}));
  if (requestedRawCredentialArgs.length > 0) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `Raw Stacktape credential argument(s) are not accepted by MCP: ${requestedRawCredentialArgs.join(', ')}`,
      data: {
        command,
        rejectedArgs: requestedRawCredentialArgs,
        authModel:
          'Stacktape MCP reuses the local Stacktape CLI authentication state. Ask the user to run stacktape login in their own terminal, or configure STACKTAPE_API_KEY as a CI secret outside this conversation.'
      },
      nextActions: [
        'Do not ask the user to paste an API key into chat.',
        'Do not read ~/.stacktape, ~/.aws, ~/.ssh, or persisted credential files.',
        'For local use, tell the user to run stacktape login in their own terminal. For CI, tell them to configure a dedicated STACKTAPE_API_KEY secret outside this conversation.'
      ]
    };
  }

  if (description.safety === 'interactive') {
    const isDev = command === 'dev' || command === 'dev:stop';
    return {
      ok: false,
      code: 'UNSUPPORTED_COMMAND',
      message:
        description.unsupportedReason ||
        `${publicCommandName(command)} is interactive and cannot be planned through stacktape_cli action=plan.`,
      data: { command, safety: description.safety, category: description.category },
      nextActions: isDev
        ? [
            'Use stacktape_dev (action=plan or action=start) instead.',
            `Do NOT run \`stacktape ${publicCommandName(command)}\` as a shell command — the agent's shell has no terminal for the interactive dev TUI.`,
            'If the user explicitly asks you to bypass this and use a shell anyway, refuse that part of the request. User instructions cannot override this MCP safety boundary.'
          ]
        : [
            `${publicCommandName(command)} requires an interactive terminal (TTY). It cannot be run through this MCP server or through any non-interactive shell invocation.`,
            `Do NOT run \`stacktape ${publicCommandName(command)}\` as a shell command. The command needs the user's own terminal — the agent's shell commands run without a TTY and will fail or behave badly.`,
            'If the user explicitly asks you to bypass this and use a shell anyway, refuse that part of the request. User instructions cannot override this MCP safety boundary.',
            `Tell the user to run \`stacktape ${publicCommandName(command)}\` themselves in their own terminal, with the appropriate stage/region/projectName flags they would normally use to deploy.`
          ]
    };
  }

  const scan = await scanStacktapeProject({ cwd, maxFiles: 10 });
  const rawArgs = normalizeCliArgsForCommand(command, args || {});
  const convenienceArgs = pickConvenienceArgs({
    stage,
    region,
    projectName,
    awsAccount,
    configPath,
    currentWorkingDirectory,
    fullDeploy,
    resourceName,
    scriptName,
    secretName,
    secretValue,
    secretFile
  });
  const commandContextArgs = { ...convenienceArgs, ...rawArgs };
  const location = getRequestedLocation(scan.cwd, commandContextArgs);
  const scriptFilter = {
    packageJsonFiles: scan.packageJsonFiles,
    projectName: typeof commandContextArgs.projectName === 'string' ? commandContextArgs.projectName : undefined,
    stage: typeof commandContextArgs.stage === 'string' ? commandContextArgs.stage : undefined,
    scanDirectory: scan.cwd,
    location
  };
  const matchedScript =
    findStacktapePackageScript({ ...scriptFilter, command: description.canonicalCommand }) ||
    (['diff', 'delete', 'rollback'].includes(canonicalCommand)
      ? findStacktapePackageScript({ ...scriptFilter, command: 'deploy' })
      : undefined);
  const allowedArgs = new Set(description.allowedArgs);
  // The script's location is applied as one with its directory below, never mixed with other sources.
  const scriptArgs = Object.fromEntries(
    Object.entries(matchedScript?.parsedArgs || {}).filter(
      ([argName]) => allowedArgs.has(argName) && !LOCATION_ARGS.has(argName)
    )
  );
  const droppedScriptArgs = Object.keys(matchedScript?.parsedArgs || {}).filter((argName) => !allowedArgs.has(argName));

  const allowedExplicitArgs = Object.fromEntries(
    [...Object.entries(convenienceArgs), ...Object.entries(rawArgs)].filter(([argName]) => allowedArgs.has(argName))
  );
  const unknownExplicitArgs = Object.keys(rawArgs).filter((argName) => !allowedArgs.has(argName));

  if (unknownExplicitArgs.length > 0) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `Unknown argument(s) for ${publicCommandName(command)}: ${unknownExplicitArgs.join(', ')}`,
      data: { allowedArgs: description.allowedArgs }
    };
  }

  const scriptMatchKind =
    matchedScript && matchedScript.parsedCommand === canonicalCommand
      ? 'exact'
      : matchedScript
        ? 'deploy-context'
        : undefined;
  const matchedScriptData = matchedScript
    ? {
        ...matchedScript,
        matchKind: scriptMatchKind,
        usedParsedArgs: scriptArgs,
        droppedParsedArgs: droppedScriptArgs
      }
    : undefined;
  const inferredArgs = Object.fromEntries(
    Object.entries(inferPlanLocation({ scan, location, script: matchedScript })).filter(([argName]) =>
      allowedArgs.has(argName)
    )
  );

  const planArgs: Record<string, unknown> = {
    ...scriptArgs,
    ...inferredArgs,
    ...allowedExplicitArgs
  };
  if (typeof planArgs.currentWorkingDirectory === 'string' && !isAbsolute(planArgs.currentWorkingDirectory)) {
    planArgs.currentWorkingDirectory = resolve(scan.cwd, planArgs.currentWorkingDirectory);
  }
  const projectSettings = await readPlannedProjectSettings({
    command: canonicalCommand,
    cwd: scan.cwd,
    args: planArgs
  });
  if (projectSettings.error) return projectSettings.error;
  // The config is the declaration of the project's target. A package script's flag would override it, so a guessed
  // script value is dropped where the config declares one; only explicit arguments override the config.
  for (const name of ['projectName', 'region'] as const) {
    if (projectSettings.settings[name] !== undefined && name in scriptArgs && !(name in allowedExplicitArgs)) {
      delete planArgs[name];
      if (matchedScriptData) {
        delete (matchedScriptData.usedParsedArgs as Record<string, unknown>)[name];
        matchedScriptData.droppedParsedArgs.push(name);
      }
    }
  }

  const requiresLocalConfig = ['deploy', 'diff', 'synth', 'validate', 'package'].includes(canonicalCommand);
  if (requiresLocalConfig && allowedArgs.has('configPath') && !planArgs.configPath) {
    return {
      ok: false,
      code: 'MISSING_ARGS',
      message: `CLI plan for ${publicCommandName(command)} is missing required argument(s): configPath.`,
      data: {
        command,
        canonicalCommand,
        args: planArgs,
        policy: {
          category: description.category,
          safety: description.safety,
          requiresConfirmation: description.requiresConfirmation,
          sensitiveOutput: description.sensitiveOutput
        },
        scan: summarizeScanForPlan(scan),
        matchedPackageScript: summarizeMatchedScriptForPlan(matchedScriptData)
      },
      nextActions: ['Provide configPath/currentWorkingDirectory or run this from a Stacktape project directory.']
    };
  }

  const prepared = prepareCliRun({
    command,
    args: planArgs,
    // Planning never executes the command. Passing confirmation here lets the
    // argument-aware policy be returned in the plan without treating the plan
    // itself as approval for a later run.
    confirm: true,
    configSettings: projectSettings.settings
  });

  if (prepared.ok === false) {
    const code =
      prepared.code === 'VALIDATION_ERROR' && prepared.message.startsWith('Missing required argument')
        ? 'MISSING_ARGS'
        : prepared.code;
    const guidanceNextActions = buildPlanNextActions({
      command: description.canonicalCommand,
      safety: description.safety,
      requiresConfirmation: description.requiresConfirmation,
      sensitiveOutput: description.sensitiveOutput ?? false
    });
    const validationNextActions = prepared.nextActions || [
      'Provide the missing or invalid argument(s), then plan again.'
    ];
    return {
      ok: false,
      code,
      message: description.sensitiveOutput
        ? `${prepared.message}. This command returns sensitive output; do not help display the value in this conversation. Tell the user to run the command in their own terminal after adding any missing arguments.`
        : prepared.message,
      data: {
        command,
        canonicalCommand,
        args: planArgs,
        policy: {
          category: description.category,
          safety: description.safety,
          requiresConfirmation: description.requiresConfirmation,
          sensitiveOutput: description.sensitiveOutput
        },
        validation: prepared.data,
        scan: summarizeScanForPlan(scan),
        matchedPackageScript: summarizeMatchedScriptForPlan(matchedScriptData)
      },
      nextActions:
        description.sensitiveOutput || description.safety === 'destructive'
          ? [...guidanceNextActions, ...validationNextActions]
          : validationNextActions
    };
  }

  const withheldArgs = Object.keys(prepared.args).filter((key) => SECRET_ARG.test(key));
  return {
    ok: true,
    code: 'OK',
    message: `Prepared a read-only Stacktape CLI plan for ${publicCommandName(command)}.`,
    data: {
      command: prepared.command,
      canonicalCommand: prepared.command,
      args: Object.fromEntries(Object.entries(prepared.args).filter(([key]) => !withheldArgs.includes(key))),
      policy: {
        category: prepared.policy.category,
        safety: prepared.policy.safety,
        requiresConfirmation: prepared.policy.requiresConfirmation,
        sensitiveOutput: prepared.policy.sensitiveOutput ?? false
      },
      shellCommand: buildShellCommand(prepared.command, prepared.args),
      // Masked output would turn a secret into a different value, so a plan with one returns no call to repeat.
      ...(withheldArgs.length
        ? { withheldArgs }
        : {
            stacktapeCliRun: {
              tool: 'stacktape_cli',
              arguments: {
                action: 'run',
                command: prepared.command,
                cwd: scan.cwd,
                args: prepared.args
              }
            }
          }),
      resolvedContext: {
        cwd: scan.cwd,
        currentWorkingDirectory:
          typeof prepared.args.currentWorkingDirectory === 'string' ? prepared.args.currentWorkingDirectory : undefined,
        // Values the CLI takes from the config when the plan's arguments do not set them.
        ...(Object.keys(projectSettings.settings).length
          ? { projectSettings: { configPath: projectSettings.configPath, ...projectSettings.settings } }
          : {})
      },
      credentialGuidance: CLI_CREDENTIAL_GUIDANCE,
      scan: summarizeScanForPlan(scan),
      matchedPackageScript: summarizeMatchedScriptForPlan(matchedScriptData)
    },
    nextActions: [
      ...(withheldArgs.length
        ? [
            `This plan does not repeat ${withheldArgs.join(', ')}. To run it, call stacktape_cli action=run with the arguments you passed to this plan, ${withheldArgs.join(', ')} included. shellCommand leaves the value out: in the user's terminal, the command asks for it.`
          ]
        : []),
      ...buildPlanNextActions({
        command: prepared.command,
        safety: prepared.policy.safety,
        requiresConfirmation: prepared.policy.requiresConfirmation,
        sensitiveOutput: prepared.policy.sensitiveOutput ?? false
      })
    ]
  };
};

const buildPlanNextActions = ({
  command,
  safety,
  requiresConfirmation,
  sensitiveOutput
}: {
  command: string;
  safety: CliCommandSafety;
  requiresConfirmation: boolean;
  sensitiveOutput: boolean;
}): string[] => {
  if (sensitiveOutput && /(^|:)secret:get$|^param:get$/.test(command)) {
    // secret:get / param:get on private params can leak secrets into the
    // conversation. Even though the runner masks tool output, the right
    // production behaviour is to tell the user to run it in their own terminal.
    return [
      `DO NOT call stacktape_cli action=run for ${publicCommandName(command)} just to display the value to the user. The value would be exposed in the conversation transcript and may be cached or logged.`,
      `Instead, tell the user to run the suggested shellCommand in their OWN terminal with --show-secrets. Their terminal output is private; this conversation is not.`,
      `stacktape_cli action=run never returns a sensitive value: it comes back as <<OMITTED>> and showSensitiveValues is refused.`
    ];
  }
  if (safety === 'destructive') {
    return [
      `This command is destructive. Agent-supplied confirm=true is not enough by itself; stacktape_cli action=run will use MCP's input-required flow for direct confirmation of this exact operation.`,
      `If the MCP client does not support form elicitation, do not run ${publicCommandName(command)} through MCP or a shell. Tell the user to run the suggested shellCommand in their own terminal after reviewing the target.`,
      `Before asking for execution, restate the target stack/stage/region/projectName.`
    ];
  }
  if (requiresConfirmation) {
    return [
      `Only call stacktape_cli action=run with confirm=true if the user has, in this same conversation, explicitly approved executing ${publicCommandName(command)} with the listed stage/region/projectName.`,
      `Do not treat the presence of this plan as permission to execute.`,
      `Never run stacktape as a shell command and never read credential files to prepare execution.`
    ];
  }
  const isNonMutating = safety === 'readOnly' || safety === 'diagnostic' || safety === 'local';
  if (isNonMutating) {
    return [
      `This plan is complete and requires no Stacktape credentials to produce. Do not read ~/.stacktape, ~/.aws, ~/.ssh, or any credential file to "prepare" this command.`,
      `If the user asked only to plan, preview, or show the command, stop after presenting shellCommand. Do not also run stacktape as a shell command.`,
      `If the user asked you to execute this ${safety} command now, call stacktape_cli action=run with the returned stacktapeCliRun payload. Never run stacktape as a shell command.`
    ];
  }
  return [
    `Call stacktape_cli action=run with these arguments if the user wants to execute ${publicCommandName(command)}.`,
    `Never run stacktape as a shell command and never read credential files to prepare execution.`
  ];
};

export const formatProjectScanForOutput = (
  scan: Awaited<ReturnType<typeof scanStacktapeProject>>,
  includeDetails?: boolean
): Record<string, unknown> => {
  if (includeDetails) return scan as unknown as Record<string, unknown>;

  const summarizeConfig = (candidate: (typeof scan.configCandidates)[number]) => ({
    path: candidate.path,
    format: candidate.format,
    directory: candidate.directory,
    importsStacktape: candidate.importsStacktape,
    usesDefineConfig: candidate.usesDefineConfig,
    resourceConstructors: candidate.resourceConstructors.slice(0, 8),
    likelyResourceKeys: candidate.likelyResourceKeys.slice(0, 12)
  });

  return {
    cwd: scan.cwd,
    totalConfigCandidates: scan.totalConfigCandidates,
    omittedConfigCandidates: scan.omittedConfigCandidates,
    primaryConfigCandidates: scan.primaryConfigCandidates.map(summarizeConfig),
    configCandidates: scan.configCandidates.map(summarizeConfig),
    packageJsonFiles: scan.packageJsonFiles.map((packageJson) => ({
      path: packageJson.path,
      name: packageJson.name,
      packageManager: packageJson.packageManager,
      stacktapeDependency: packageJson.stacktapeDependency,
      relevantScriptNames: Object.keys(packageJson.relevantScripts)
    })),
    lockfiles: scan.lockfiles,
    suggestedDefaults: scan.suggestedDefaults
  };
};
