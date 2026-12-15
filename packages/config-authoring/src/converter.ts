import type {
  AuthoringStacktapeConfig,
  CompiledStacktapeConfig,
  DefinedStacktapeConfig,
  GetConfigParams
} from './config.js';
import { compileAuthoringConfig, getConfigSettings, isCompiledStacktapeConfig } from './config.js';
import { renderTypescriptConfig } from './typescript-source.js';
import { parseYaml, stringifyToYaml } from './yaml.js';

/** Default params for executing defineConfig */
const DEFAULT_CONFIG_PARAMS: GetConfigParams = {
  stage: 'dev',
  projectName: 'test',
  region: 'us-east-1',
  cliArgs: {},
  command: 'deploy',
  awsProfile: 'default',
  user: { id: '123', name: 'John Doe', email: 'john.doe@example.com' }
};

/** Check if a value contains functions or other non-serializable content */
const containsNonSerializable = (value: unknown, path = ''): string | null => {
  if (value === null || value === undefined) return null;

  if (typeof value === 'function') {
    return `Function found at ${path || 'root'}`;
  }

  if (typeof value === 'symbol') {
    return `Symbol found at ${path || 'root'}`;
  }

  if (value instanceof Date || value instanceof RegExp) {
    return `${value.constructor.name} found at ${path || 'root'}`;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const result = containsNonSerializable(value[i], `${path}[${i}]`);
      if (result) return result;
    }
    return null;
  }

  if (typeof value === 'object') {
    for (const key of Object.keys(value)) {
      const result = containsNonSerializable((value as Record<string, unknown>)[key], path ? `${path}.${key}` : key);
      if (result) return result;
    }
    return null;
  }

  return null;
};

/**
 * @throws Error if config contains functions or non-serializable values
 */
const configObjectToYaml = (config: Record<string, unknown>): string => {
  // Check for non-serializable content
  const nonSerializable = containsNonSerializable(config);
  if (nonSerializable) {
    throw new Error(`Config contains dynamic/non-serializable content: ${nonSerializable}. Cannot convert to YAML.`);
  }

  return stringifyToYaml(config);
};

/**
 * Validates that a config object can be serialized to YAML (no dynamic content).
 * @throws Error if config contains non-serializable content
 */
const validateSerializable = (config: Record<string, unknown>): void => {
  const nonSerializable = containsNonSerializable(config);
  if (nonSerializable) {
    throw new Error(`Config contains dynamic/non-serializable content: ${nonSerializable}`);
  }
};

/**
 * Converts a TypeScript config (with classes) to a plain serialized config object.
 * Handles both defineConfig style (function) and plain object configs.
 */
type ConfigExport = Record<string, unknown> | DefinedStacktapeConfig;

const typescriptConfigToObject = (
  configOrFn: ConfigExport,
  params: Partial<GetConfigParams> = {}
): Record<string, unknown> => {
  // A config that declares its settings runs with them, the way the CLI runs it without overriding flags.
  const settings = Object.fromEntries(
    Object.entries(getConfigSettings(configOrFn) ?? {}).filter(([, value]) => value !== undefined)
  ) as Partial<GetConfigParams>;
  const mergedParams: GetConfigParams = { ...DEFAULT_CONFIG_PARAMS, ...settings, ...params };

  // If it's a function (from defineConfig), call it
  const configOrCompiled: Record<string, unknown> | CompiledStacktapeConfig =
    typeof configOrFn === 'function' ? configOrFn(mergedParams) : configOrFn;

  const compiledConfig = isCompiledStacktapeConfig(configOrCompiled)
    ? configOrCompiled
    : compileAuthoringConfig(configOrCompiled as unknown as AuthoringStacktapeConfig);
  const transformedResources = Object.keys(compiledConfig.transforms);
  if (transformedResources.length) {
    throw new Error(
      `Cannot convert resource transforms from TypeScript to YAML (CloudFormation resources: ${transformedResources
        .map((name) => `\`${name}\``)
        .join(', ')}).`
    );
  }
  if (compiledConfig.finalTransform) {
    throw new Error('Cannot convert a final template transform from TypeScript to YAML.');
  }
  return compiledConfig.config as unknown as Record<string, unknown>;
};

/**
 * Serializes an already-loaded authoring config to YAML.
 *
 * This deliberately does not accept source text. TypeScript configuration is executable code;
 * evaluating editor or documentation text here would run it in the caller's browser/server origin.
 * The CLI remains the only source-code execution boundary.
 *
 * @throws Error if config contains transforms or other content YAML cannot represent
 */
export const convertAuthoringConfigToYaml = (input: ConfigExport, params: Partial<GetConfigParams> = {}): string => {
  if (!input || (typeof input !== 'object' && typeof input !== 'function')) {
    throw new TypeError('Expected an already-loaded Stacktape authoring config, not source text.');
  }

  const config = typescriptConfigToObject(input, params);

  // Validate it can be serialized
  validateSerializable(config);

  return configObjectToYaml(config);
};

/**
 * Converts YAML string to TypeScript config code.
 * Generates code using Stacktape SDK classes.
 */
export const convertYamlToTypescript = (yamlContent: string): string => {
  const config = parseYaml(yamlContent);

  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('Invalid YAML: expected an object with resources/scripts');
  }

  return renderTypescriptConfig(config as Record<string, unknown>);
};
