import type { StacktapeConfig } from '@stacktape/config';
import type { StageType } from '@stacktape/console-api/stages';
import { REGIONS_WITHOUT_DURABLE_FUNCTIONS } from '@domain-services/stacktape-features/names';
import {
  describeVisitWake,
  productionReason,
  resolveStagePowerSettings,
  sleepingDatabasesOf,
  stageClassificationForSleep
} from '@domain-services/stacktape-features/stage-power-feature';
import type { StackContext } from '@domain-services/stack-context';
import { DEFAULT_IDLE_MINUTES } from '@helper-lambdas/stagePower/contract';
import { CliError } from '@utils/errors';
import type { ConfigManager } from '..';

/**
 * Preview defaults: a deploy that its caller marks as a preview gets `stackConfig.sleep.whenIdle: true` and
 * `resources.useSpotInstances: true` on its container services, wherever the config leaves them out.
 *
 * Whether a deploy is a preview comes only from whoever runs it: the `--preview` flag or `STACKTAPE_PREVIEW`, which the
 * Stacktape Console sets for its pull-request deploys. The stage name never decides it. A stage that does not count as
 * non-production by sleep's own rule gets neither default, whatever the caller says.
 *
 * The defaults are written into the configuration before it is validated, so every later step (validation, the
 * template, the settings record, the price, the stored configuration) sees one configuration.
 */

/** The environment variable that marks a deploy as a preview, for callers that cannot add a flag. */
export const PREVIEW_ENV = 'STACKTAPE_PREVIEW';

/** The commands a preview changes: a deploy, and `diff`, which shows what that deploy would change. */
const PREVIEW_COMMANDS = ['deploy', 'diff'];

/** Container services that can run on Fargate Spot (`resources.useSpotInstances`). */
const SPOT_RESOURCE_TYPES = ['web-service', 'worker-service', 'private-service', 'multi-container-workload'];

export type PreviewContext = Readonly<{ source: 'flag' | 'environment' }>;

/**
 * Whether this command deploys a preview. The flag wins over the environment, so `--preview false` turns off a
 * preview that the environment asks for.
 */
export const readPreviewContext = ({
  command,
  flag,
  env
}: {
  command: string | null | undefined;
  flag: boolean | undefined;
  env: string | undefined;
}): PreviewContext | undefined => {
  if (!command || !PREVIEW_COMMANDS.includes(command)) return undefined;
  if (flag !== undefined) return flag ? { source: 'flag' } : undefined;
  const value = env?.trim().toLowerCase();
  if (!value || value === 'false' || value === '0') return undefined;
  if (value === 'true' || value === '1') return { source: 'environment' };
  throw new CliError({
    category: 'CLI',
    code: 'CLI_PREVIEW_ENV_INVALID',
    message: `\`${PREVIEW_ENV}\` is \`${env}\`. It must be \`true\` or \`false\`.`,
    hints: `Set \`${PREVIEW_ENV}=true\` for a preview deploy, or pass \`--preview\`.`
  });
};

export type PreviewDefaults = Readonly<{
  source: PreviewContext['source'];
  /** Why the stage gets no default: it counts as production. */
  production?: string;
  sleep:
    | {
        kind: 'applied';
        afterMinutes: number;
        /** The databases the sleep stops: a visit waits for them to start. Absent in defaults of earlier versions. */
        databases?: string[];
      }
    | { kind: 'config' }
    | { kind: 'not-possible'; reason: string }
    | { kind: 'production' };
  spot: {
    /** Services that run on Spot because of the default. */
    applied: string[];
    /** Services whose config sets `useSpotInstances` itself. */
    config: string[];
    /** Services that cannot run on Spot, with the reason. */
    notPossible: { name: string; reason: string }[];
  };
}>;

type PlainObject = Record<string, unknown>;
const isPlainObject = (value: unknown): value is PlainObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Sets `value` at `path` in a configuration as authored, when every object on the way is a plain object. A directive
 * on the way (a string such as `$File(...)`) stays as it is: the authored copy is only stored and compared.
 */
const setAuthored = (root: unknown, path: string[], value: unknown) => {
  let node = root;
  for (const key of path.slice(0, -1)) {
    if (!isPlainObject(node)) return;
    if (node[key] === undefined) node[key] = {};
    node = node[key];
  }
  const leaf = path.at(-1)!;
  if (isPlainObject(node) && node[leaf] === undefined) node[leaf] = value;
};

const removeAuthored = (root: unknown, path: string[], expected: unknown) => {
  let node = root;
  for (const key of path.slice(0, -1)) {
    if (!isPlainObject(node)) return;
    node = node[key];
  }
  const leaf = path.at(-1)!;
  if (isPlainObject(node) && node[leaf] === expected) delete node[leaf];
};

const applySpotDefaults = (config: StacktapeConfig, rawConfig: StacktapeConfig | null | undefined) => {
  const spot: PreviewDefaults['spot'] = { applied: [], config: [], notPossible: [] };
  for (const [name, resource] of Object.entries((config.resources ?? {}) as Record<string, unknown>)) {
    if (!isPlainObject(resource) || !SPOT_RESOURCE_TYPES.includes(resource.type as string)) continue;
    const properties = isPlainObject(resource.properties) ? resource.properties : undefined;
    const resources = isPlainObject(properties?.resources) ? properties.resources : undefined;
    if (resources?.useSpotInstances !== undefined) {
      spot.config.push(name);
    } else if (!resources) {
      spot.notPossible.push({ name, reason: 'it has no `resources`' });
    } else if (Array.isArray(resources.instanceTypes) && resources.instanceTypes.length) {
      spot.notPossible.push({ name, reason: 'it runs on EC2 instances (`instanceTypes`)' });
    } else if (properties?.deployment) {
      spot.notPossible.push({ name, reason: 'it shifts traffic gradually (`deployment`)' });
    } else {
      resources.useSpotInstances = true;
      setAuthored(rawConfig, ['resources', name, 'properties', 'resources', 'useSpotInstances'], true);
      spot.applied.push(name);
    }
  }
  return spot;
};

/** What a sleep could stop: nothing means `sleep` would add the stage check and its workflow for no saving. */
const stopsSomething = (settings: ReturnType<typeof resolveStagePowerSettings>) => Boolean(settings?.targets.length);

const applySleepDefault = ({
  configManager,
  rawConfig,
  stack
}: {
  configManager: ConfigManager;
  rawConfig: StacktapeConfig | null | undefined;
  stack: StackContext;
}): PreviewDefaults['sleep'] => {
  const config = configManager.loadedConfig;
  const sleep = config.stackConfig?.sleep;
  if (sleep === false || (isPlainObject(sleep) && sleep.whenIdle !== undefined)) return { kind: 'config' };
  if (sleep !== undefined && !isPlainObject(sleep)) return { kind: 'config' };
  if (REGIONS_WITHOUT_DURABLE_FUNCTIONS.includes(stack.region)) {
    return { kind: 'not-possible', reason: `sleep is not available in ${stack.region}` };
  }
  config.stackConfig ??= {};
  const stackConfig = config.stackConfig;
  const authored = sleep;
  stackConfig.sleep = { ...authored, whenIdle: true };
  const undo = () => {
    if (authored === undefined) delete stackConfig.sleep;
    else stackConfig.sleep = authored;
  };
  let databases: string[];
  try {
    const settings = resolveStagePowerSettings({ config: configManager, stack });
    if (!stopsSomething(settings)) {
      undo();
      return { kind: 'not-possible', reason: 'nothing in this stage stops while it sleeps' };
    }
    databases = sleepingDatabasesOf(settings!.targets);
  } catch (error) {
    undo();
    if (!(error instanceof CliError)) throw error;
    // When the config's own `sleep` is what fails, validation reports it next, with its hints.
    return { kind: 'not-possible', reason: error.message };
  }
  if (authored === undefined) setAuthored(rawConfig, ['stackConfig', 'sleep'], { whenIdle: true });
  else setAuthored(rawConfig, ['stackConfig', 'sleep', 'whenIdle'], true);
  return { kind: 'applied', afterMinutes: DEFAULT_IDLE_MINUTES, databases };
};

/**
 * Writes the preview defaults into `configManager.config` and the authored `rawConfig`, and says what it wrote. Runs
 * once, right after the configuration is resolved and before it is validated.
 */
export const applyPreviewDefaults = ({
  context,
  configManager,
  rawConfig,
  stack,
  consoleStageType
}: {
  context: PreviewContext;
  configManager: ConfigManager;
  rawConfig: StacktapeConfig | null | undefined;
  stack: StackContext;
  consoleStageType: StageType | undefined;
}): PreviewDefaults => {
  const stageType = stageClassificationForSleep({
    stageName: stack.stage,
    explicitStageType: configManager.loadedConfig.stackConfig?.stageType,
    consoleStageType
  });
  if (stageType.type !== 'non-production') {
    return {
      source: context.source,
      production: productionReason(stack.stage, stageType.source),
      sleep: { kind: 'production' },
      spot: { applied: [], config: [], notPossible: [] }
    };
  }
  const spot = applySpotDefaults(configManager.loadedConfig, rawConfig);
  try {
    return { source: context.source, sleep: applySleepDefault({ configManager, rawConfig, stack }), spot };
  } catch (error) {
    // Spot was written before sleep failed; a configuration that does not validate leaves nothing behind.
    for (const name of spot.applied) {
      const resource = (configManager.loadedConfig.resources as Record<string, unknown>)[name];
      const properties =
        isPlainObject(resource) && isPlainObject(resource.properties) ? resource.properties : undefined;
      if (isPlainObject(properties?.resources)) delete properties.resources.useSpotInstances;
      removeAuthored(rawConfig, ['resources', name, 'properties', 'resources', 'useSpotInstances'], true);
    }
    throw error;
  }
};

const names = (list: string[]) => {
  const quoted = list.map((name) => `\`${name}\``);
  return quoted.length < 2 ? quoted.join('') : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`;
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The deploy's one line about the preview defaults. */
export const describePreviewDefaults = (defaults: PreviewDefaults): string => {
  if (defaults.production) {
    return `Preview deploy without its defaults (sleep when unused, Spot): stage counts as production, because ${defaults.production}.`;
  }
  const { sleep, spot } = defaults;
  const did = [
    ...(sleep.kind === 'applied' ? [`puts this stage to sleep after ${sleep.afterMinutes} minutes without use`] : []),
    ...(spot.applied.length ? [`runs ${names(spot.applied)} on Spot`] : [])
  ];
  const fromConfig = [
    ...(sleep.kind === 'config' ? ['`sleep`'] : []),
    ...(spot.config.length ? [`\`useSpotInstances\` of ${names(spot.config)}`] : [])
  ];
  const notPossible = [
    ...(sleep.kind === 'not-possible' ? [`no sleep: ${sleep.reason.replace(/\.$/, '')}`] : []),
    ...spot.notPossible.map(({ name, reason }) => `not on Spot: \`${name}\`, because ${reason}`)
  ];
  const sentences = [
    did.length
      ? `Preview deploy: Stacktape ${did.join(' and ')}.`
      : 'Preview deploy: no default applies to this stage.',
    // How long a reviewer who opens the link waits. The deploy's sleep line, printed later with the price estimate,
    // says how to keep a database running and what that costs.
    ...(sleep.kind === 'applied' && sleep.databases
      ? [describeVisitWake({ databases: sleep.databases, keepAwake: false })]
      : []),
    ...(fromConfig.length ? [`The config sets ${fromConfig.join(' and ')} itself, and the config wins.`] : []),
    ...(notPossible.length ? [`${capitalize(notPossible.join('; '))}.`] : [])
  ];
  return sentences.join(' ');
};
