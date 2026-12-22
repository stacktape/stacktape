import { isDeferredCfFormat, resolveDeferredCfFormat } from './deferred-cf-format.js';
import { isProductionStageName } from '@stacktape/console-api/stages';
import { getEmbeddedDirectives } from './directive-expressions.js';
import { type REFERENCE_TARGETS } from './reference-targets.js';
import { CHILD_RESOURCES } from './child-resources.js';
import { getStpNameForResource } from '@stacktape/naming/stacktape-resource-names';
import { type RESOURCES_CONVERTIBLE_TO_CLASSES } from './class-config.js';
import type { AlarmDefinitionBase, AlarmTrigger } from '@stacktape/config/alarms';
import type { StacktapeConfig } from '@stacktape/config';
import type { StacktapeResourceType } from '@stacktape/config/resource-types';
import type { StacktapeResourceDefinition } from '@stacktape/config/shared';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';

// Private symbols for internal methods - not accessible from outside
// Use Symbol.for() so it can be accessed across modules (crucial for npm package interop)
export const getParamReferenceSymbol = Symbol.for('stacktape:getParamReference');
const getTypeSymbol = Symbol.for('stacktape:getType');
const getPropertiesSymbol = Symbol.for('stacktape:getProperties');
const getReferencedResourceSymbol = Symbol.for('stacktape:getReferencedResource');
const getReferencedParamSymbol = Symbol.for('stacktape:getReferencedParam');
const resourceParamRefSymbol = Symbol.for('stacktape:isResourceParamRef');
const baseTypePropertiesSymbol = Symbol.for('stacktape:isBaseTypeProperties');
const alarmSymbol = Symbol.for('stacktape:isAlarm');

// Duck-type checkers - use symbols instead of instanceof for cross-module compatibility
const isBaseResource = (value: unknown): value is BaseResource =>
  value !== null && typeof value === 'object' && getTypeSymbol in value;

const isBaseTypeProperties = (value: unknown): value is BaseTypeProperties =>
  value !== null && typeof value === 'object' && baseTypePropertiesSymbol in value;

const isAlarm = (value: unknown): value is Alarm => value !== null && typeof value === 'object' && alarmSymbol in value;

const isResourceParamReference = (value: unknown): value is ResourceParamReference =>
  value !== null && typeof value === 'object' && resourceParamRefSymbol in value;

/**
 * A reference to a resource parameter that will be resolved at runtime.
 * The compiler resolves the target resource from the config's `resources` keys.
 */
export class ResourceParamReference {
  readonly #resource: BaseResource;
  readonly #param: string;
  readonly [resourceParamRefSymbol] = true;

  constructor(resource: BaseResource, param: string) {
    this.#resource = resource;
    this.#param = param;
  }

  [getReferencedResourceSymbol](): BaseResource {
    return this.#resource;
  }

  [getReferencedParamSymbol](): string {
    return this.#param;
  }

  toString(): never {
    throw new TypeError(
      "A Stacktape resource parameter reference cannot be converted to a string while the config is being authored. Pass it directly as a configuration value, or put it into a longer string with `$CfFormat('https://{}', api.domain)`."
    );
  }

  toJSON(): never {
    return this.toString();
  }

  valueOf(): never {
    return this.toString();
  }
}

/**
 * Base class for type/properties structures (engines, packaging, events, etc.)
 */
export class BaseTypeProperties<Type extends string = string, Properties = unknown> {
  public readonly type: Type;
  public readonly properties: Properties;
  readonly [baseTypePropertiesSymbol] = true;

  constructor(type: Type, properties: Properties) {
    this.type = type;
    this.properties = properties;
  }
}

/**
 * Base class for type-only structures (no properties field, just type discriminator)
 */
export class BaseTypeOnly<Type extends string = string> {
  public readonly type: Type;
  readonly [baseTypePropertiesSymbol] = true;

  constructor(type: Type) {
    this.type = type;
  }
}

/** A trigger may hold resource objects in place of their names, as the ones its class takes. */
type AuthoringAlarmTrigger = AlarmTrigger | WithAuthoringNamedResourceReferences<AlarmTrigger>;

/**
 * Defines a CloudWatch alarm that monitors a metric and triggers notifications when thresholds are breached.
 *
 * Alarms can be attached to resources like Lambda functions, databases, load balancers, SQS queues, and HTTP API Gateways.
 * When the alarm condition is met (e.g., error rate exceeds 5%), notifications are sent to configured targets (Slack, email, MS Teams).
 *
 * @example
 * ```ts
 * new Alarm({
 *   trigger: new LambdaErrorRateTrigger({ thresholdPercent: 5 }),
 *   evaluation: { period: 60, evaluationPeriods: 3, breachedPeriods: 2 },
 *   notificationChannels: [
 *     {
 *       type: 'slack',
 *       properties: { conversationId: 'C0123456789', accessToken: $Secret('slack-bot-token') }
 *     }
 *   ],
 *   description: 'Lambda error rate exceeded 5%'
 * })
 * ```
 */
export type AuthoringAlarmProps<Trigger extends AuthoringAlarmTrigger = AlarmTrigger> = AlarmDefinitionBase & {
  trigger: WithAuthoringNamedResourceReferences<Trigger>;
};

export class Alarm<Trigger extends AuthoringAlarmTrigger = AlarmTrigger> {
  readonly [alarmSymbol] = true;
  public readonly trigger: AuthoringAlarmProps<Trigger>['trigger'];
  public readonly evaluation?: NonNullable<AuthoringAlarmProps<Trigger>['evaluation']>;
  public readonly notificationChannels?: NonNullable<AuthoringAlarmProps<Trigger>['notificationChannels']>;
  public readonly includeInHistory?: NonNullable<AuthoringAlarmProps<Trigger>['includeInHistory']>;
  public readonly description?: NonNullable<AuthoringAlarmProps<Trigger>['description']>;

  constructor(props: AuthoringAlarmProps<Trigger>) {
    this.trigger = props.trigger;
    if (props.evaluation !== undefined) this.evaluation = props.evaluation;
    if (props.notificationChannels !== undefined) this.notificationChannels = props.notificationChannels;
    if (props.includeInHistory !== undefined) this.includeInHistory = props.includeInHistory;
    if (props.description !== undefined) this.description = props.description;
  }
}

/**
 * Base resource class that provides common functionality
 */
export class BaseResource<Type extends StacktapeResourceType = StacktapeResourceType, Properties = unknown> {
  private readonly _type: Type;
  private readonly _properties: Properties;

  constructor(type: Type, properties: Properties) {
    this._type = type;

    this._properties = properties;
  }

  // Private methods using symbols - not accessible from outside or in autocomplete
  [getParamReferenceSymbol](paramName: string): ResourceParamReference {
    return new ResourceParamReference(this, paramName);
  }

  [getTypeSymbol](): Type {
    return this._type;
  }

  [getPropertiesSymbol](): Properties {
    return this._properties;
  }
}

/**
 * Flatten nested objects into dot-notation paths.
 * E.g., { SmsConfiguration: { ExternalId: 'value' } } becomes { 'SmsConfiguration.ExternalId': 'value' }
 * Preserves arrays, non-plain objects, and map-like objects with special keys as leaf values.
 */
function flattenToDotNotation(obj: Record<string, unknown>, prefix = ''): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const key in obj) {
    const value = obj[key];
    const newKey = prefix ? `${prefix}.${key}` : key;

    // Check if value is a plain object (not array, not null, not special types)
    if (isRecord(value) && !Array.isArray(value) && value.constructor === Object) {
      // Preserve map-like objects with non-path-safe keys (for example
      // RDS parameter names like "rds.allowed_extensions" or OpenSearch options).
      // This prevents splitting literal keys into nested paths later.
      if (Object.keys(value).some((childKey) => !/^[A-Za-z0-9_]+$/.test(childKey))) {
        result[newKey] = value;
        continue;
      }
      // Recursively flatten nested objects
      Object.assign(result, flattenToDotNotation(value, newKey));
    } else {
      // Leaf value - keep as is
      result[newKey] = value;
    }
  }

  return result;
}

const transformChildResourceProperties = ({
  resourceName,
  resourceType,
  values,
  operation,
  transformValue
}: {
  resourceName: string;
  resourceType: string;
  values: Record<string, unknown>;
  operation: 'override' | 'transform';
  transformValue: (value: unknown, currentValue: unknown) => unknown;
}): Record<string, unknown> => {
  const propertyNameMap = new Map(
    (CHILD_RESOURCES[resourceType as StacktapeResourceType] || []).map((childResource) => [
      childResource.logicalName.name,
      childResource
    ])
  );
  const result: Record<string, unknown> = {};
  const unsupported = (propertyName: string) =>
    new Error(
      `${operation === 'override' ? 'Override' : 'Transform'} of property ${propertyName} of resource ${resourceName} is not supported.\n\n` +
        `Remove the ${operation}, run 'stacktape synth' command, and find the logical name of the resource you want to ${operation} manually. Then add it to the ${operation}s object.`
    );

  for (const [propertyName, value] of Object.entries(values)) {
    const childResource = propertyNameMap.get(propertyName);
    if (!childResource) {
      // An explicit CloudFormation logical name is already in its final form.
      result[propertyName] = value;
      continue;
    }
    if (childResource.unresolvable) {
      throw unsupported(propertyName);
    }

    // A child of a nested resource is named after that resource, the way the CLI names nested resources.
    const ownerName = childResource.nestedResource
      ? getStpNameForResource({
          nameChain: [resourceName, childResource.nestedResource],
          parentResourceType: resourceType
        })
      : resourceName;
    // Each child's naming function takes its own arguments, so it is called with the owner and the child's `args`.
    const nameWith = (args: unknown[]): string => {
      const name: unknown = Reflect.apply(childResource.logicalName, undefined, args);
      if (typeof name !== 'string') throw new TypeError(`${childResource.logicalName.name} returned no name.`);
      return name;
    };
    let logicalName: string;
    try {
      logicalName = nameWith([ownerName, ...(childResource.args ?? [])]);
    } catch {
      try {
        logicalName = nameWith([]);
      } catch {
        logicalName = propertyName;
      }
    }
    if (logicalName.includes('undefined')) {
      throw unsupported(propertyName);
    }
    result[logicalName] = transformValue(value, result[logicalName]);
  }

  return result;
};

/** Transform user-friendly override property names to CloudFormation logical names. */
function transformOverridesToLogicalNames(
  resourceName: string,
  resourceType: string,
  overrides: Record<string, unknown>
): Record<string, unknown> {
  return transformChildResourceProperties({
    resourceName,
    resourceType,
    values: overrides,
    operation: 'override',
    // Each child resource's override is an object of property paths; several keys can name the same child.
    transformValue: (value, currentValue) => ({
      ...(isRecord(currentValue) ? currentValue : {}),
      ...(isRecord(value) ? flattenToDotNotation(value) : {})
    })
  });
}

/** Transform user-friendly transform property names to CloudFormation logical names. */
function transformTransformsToLogicalNames(
  resourceName: string,
  resourceType: string,
  transforms: Record<string, unknown>
): Record<string, unknown> {
  return transformChildResourceProperties({
    resourceName,
    resourceType,
    values: transforms,
    operation: 'transform',
    transformValue: (value) => value
  });
}

type ConfigCliArgs = Readonly<Record<string, unknown>>;

export type ResourceTransform = (
  properties: Record<string, unknown>
) => Partial<Record<string, unknown>> | Record<string, unknown>;

export type { CloudFormationTemplate };

export type FinalTransform = <Template extends CloudFormationTemplate>(template: Template) => Template;

type AuthoringResourceCustomization = {
  overrides?: Record<string, Record<string, unknown>>;
  transforms?: Record<string, ResourceTransform>;
};

type ResourceDefinitionOf<Type extends StacktapeResourceType> = Extract<StacktapeResourceDefinition, { type: Type }>;

type ResourcePropertiesOf<Type extends StacktapeResourceType> =
  ResourceDefinitionOf<Type> extends {
    properties?: infer Properties;
  }
    ? NonNullable<Properties>
    : Record<string, never>;

/** `{ NAME: value }`, accepted wherever the model lists variables as `{ name, value }`. Compiling makes it the list. */
type AuthoringVariables<Key> = Key extends 'environment' | 'injectEnvironment'
  ? Record<string, string | number | boolean>
  : Key extends 'secrets'
    ? Record<string, string>
    : never;

type ReferencePropertyKey = keyof typeof REFERENCE_TARGETS;

type ScriptType = NonNullable<StacktapeConfig['scripts']>[string]['type'];

type ReferencedObject<Key extends ReferencePropertyKey> =
  (typeof REFERENCE_TARGETS)[Key] extends readonly StacktapeResourceType[]
    ? BaseResource<(typeof REFERENCE_TARGETS)[Key][number]>
    : (typeof REFERENCE_TARGETS)[Key] extends 'script'
      ? BaseTypeOnly<ScriptType>
      : BaseResource;

type IsDirectResourceReference<
  Key,
  ResourceType extends StacktapeResourceType | undefined
> = Key extends ReferencePropertyKey
  ? Key extends 'bucketName'
    ? ResourceType extends 'agentcore-browser'
      ? false
      : true
    : true
  : false;

/**
 * The authored model as TypeScript configs may write it, at any depth: resource objects where the model takes a name,
 * and variables as an object instead of a list.
 */
export type WithAuthoringNamedResourceReferences<
  Value,
  ResourceType extends StacktapeResourceType | undefined = undefined
> = Value extends ((...args: any[]) => unknown) | BaseTypeOnly
  ? Value
  : Value extends readonly (infer Item)[]
    ? Array<WithAuthoringNamedResourceReferences<Item, ResourceType>>
    : Value extends object
      ? {
          [Key in keyof Value]: IsDirectResourceReference<Key, ResourceType> extends true
            ? Value[Key] extends string | undefined
              ? Value[Key] | ReferencedObject<Key & ReferencePropertyKey>
              : Value[Key] extends string[] | undefined
                ? Array<string | ReferencedObject<Key & ReferencePropertyKey>> | Extract<Value[Key], undefined>
                : WithAuthoringNamedResourceReferences<Value[Key], ResourceType>
            : WithAuthoringNamedResourceReferences<Value[Key], ResourceType> | AuthoringVariables<Key>;
        }
      : Value;

type ResourceMetadata = (typeof RESOURCES_CONVERTIBLE_TO_CLASSES)[number];

type ConnectableResourceClassName<Definition = ResourceMetadata> = Definition extends {
  canConnectTo: readonly (infer ClassName)[];
}
  ? ClassName
  : never;

type ResourceTypeForClassName<ClassName> = Extract<ResourceMetadata, { className: ClassName }>['resourceType'];

type ConnectableResourceType<Type extends StacktapeResourceType> = Extract<
  ResourceTypeForClassName<ConnectableResourceClassName<Extract<ResourceMetadata, { resourceType: Type }>>>,
  StacktapeResourceType
>;

type AuthoringResourceReference<Type extends StacktapeResourceType | 'script' = 'script'> = Type extends 'script'
  ? BaseResource<Extract<ResourceTypeForClassName<ConnectableResourceClassName>, StacktapeResourceType>>
  : BaseResource<ConnectableResourceType<Extract<Type, StacktapeResourceType>>>;

type HasAuthoringConnectTo<Properties, Type extends StacktapeResourceType | 'script'> = Type extends 'script'
  ? 'connectTo' extends keyof Properties
    ? true
    : false
  : Extract<ResourceMetadata, { resourceType: Type }> extends { hasAugmentedProps: true }
    ? true
    : 'connectTo' extends keyof Properties
      ? true
      : false;

export type WithAuthoringResourceReferences<
  Properties,
  ResourceType extends StacktapeResourceType | 'script' = 'script'
> = Omit<Properties, 'connectTo'> &
  (HasAuthoringConnectTo<Properties, ResourceType> extends true
    ? { connectTo?: Array<string | AuthoringResourceReference<ResourceType>> }
    : unknown);

type ResourcesWithoutCloudFormationCustomization =
  | 'convex'
  | 'custom-resource-definition'
  | 'custom-resource-instance'
  | 'deployment-script'
  | 'email-sender'
  | 'kafka-cluster'
  | 'mongo-db-atlas-cluster'
  | 'upstash-redis'
  | 'aws-cdk-construct';

export type AuthoringResourceProps<Type extends StacktapeResourceType> = WithAuthoringResourceReferences<
  WithAuthoringNamedResourceReferences<ResourcePropertiesOf<Type>, Type>,
  Type
> &
  (Type extends ResourcesWithoutCloudFormationCustomization ? unknown : AuthoringResourceCustomization);

/**
 * The object a `defineConfig` callback returns. The project name and region are not part of it: they are declared in
 * the settings object, the first argument of `defineConfig`, so the CLI can read them before it runs the callback.
 */
export type AuthoringStacktapeConfig = Omit<
  StacktapeConfig,
  'resources' | 'scripts' | 'projectName' | 'region' | 'hooks' | 'stackConfig'
> &
  WithAuthoringNamedResourceReferences<Pick<StacktapeConfig, 'hooks' | 'stackConfig'>> & {
    resources: Record<string, BaseResource | WithAuthoringNamedResourceReferences<StacktapeResourceDefinition>>;
    scripts?: Record<
      string,
      BaseTypeProperties | WithAuthoringNamedResourceReferences<NonNullable<StacktapeConfig['scripts']>[string]>
    >;
    finalTransform?: FinalTransform;
  };

export type CompiledStacktapeConfig = {
  readonly format: 'stacktape-compiled-config';
  readonly version: 1;
  readonly config: StacktapeConfig;
  readonly transforms: Record<string, ResourceTransform>;
  readonly finalTransform: FinalTransform | null;
};

/**
 * Project settings declared in the first argument of `defineConfig`. The CLI reads them from the file without running
 * it, so the values must be string literals:
 *
 * ```ts
 * export default defineConfig({ projectName: 'my-app', region: 'eu-west-1' }, ({ stage }) => ({ resources: {} }));
 * ```
 */
export type ConfigSettings = {
  /** Identifies the Stacktape project. Together with the stage, it determines the stack name `{projectName}-{stage}`. */
  projectName?: string;
  /** AWS region the project deploys to. A `--region` argument overrides it for one command. */
  region?: StacktapeConfig['region'];
};

// Symbol.for() keeps the settings readable when the config imports an installed copy of the `stacktape` package.
const configSettingsSymbol = Symbol.for('stacktape:configSettings');

/** What a command passes to a defined config, which works out `isProd` itself. */
export type ConfigRunParams = Omit<GetConfigParams, 'isProd'>;

export type DefinedStacktapeConfig = (params: ConfigRunParams) => CompiledStacktapeConfig;

export type GetConfigParams = {
  /**
   * Project name of this operation. It is always present when the config declares `projectName` in the settings
   * object of `defineConfig`; otherwise it is the value of `--project` or the machine-wide default, when there is one.
   */
  projectName?: string;
  /**
   * Stage ("environment") used for this operation
   */
  stage: string;
  /**
   * Whether the stage is production, judged by its name: `prod`, `production`, `prd` and `live` are, also as a part of
   * a name such as `prod-eu`. A name that also says something else, such as `pre-prod` or `prod-test`, is not.
   * A `stackConfig.stageType` you return does not change it, because this function runs first.
   */
  isProd: boolean;
  /**
   * AWS region used for this operation
   * The list of available regions is available at https://www.aws-services.info/regions.html
   */
  region: string;
  /**
   * List of arguments passed to the operation
   */
  cliArgs: ConfigCliArgs;
  /**
   * Stacktape command used to perform this operation (for example deploy, delete, etc.)
   */
  command: string;
  /**
   * Locally-configured AWS profile used to execute the operation.
   * Doesn't apply if you have your AWS account connected in "automatic" mode.
   */
  awsProfile: string;
  /**
   * Information about the authenticated Stacktape user, when the command uses the Stacktape control plane.
   * Local commands such as `package`, `synth`, and `validate` do not authenticate a Stacktape user.
   */
  user?: {
    id: string;
    name: string;
    email: string;
  };
};

/** Parameters of a config that declares project settings: a declared project name is always passed to the callback. */
export type GetConfigParamsWithSettings<Settings extends ConfigSettings = ConfigSettings> = GetConfigParams &
  (Settings extends { projectName: string } ? { projectName: string } : unknown);

const SETTINGS_FORM =
  "export default defineConfig({ projectName: 'my-app', region: 'eu-west-1' }, ({ stage }) => ({ resources: { ... } }))";

const validateConfigSettings = (settings: unknown): Readonly<ConfigSettings> => {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new TypeError(`The first argument of defineConfig must be the project settings object: ${SETTINGS_FORM}.`);
  }
  for (const [key, value] of Object.entries(settings)) {
    if (key !== 'projectName' && key !== 'region') {
      throw new TypeError(
        `defineConfig settings accept only \`projectName\` and \`region\`, not \`${key}\`. Return other configuration from the callback: ${SETTINGS_FORM}.`
      );
    }
    if (typeof value !== 'string' || value === '') {
      throw new TypeError(`defineConfig setting \`${key}\` must be a non-empty string literal: ${SETTINGS_FORM}.`);
    }
  }
  return Object.freeze({ ...(settings as ConfigSettings) });
};

const rejectReturnedSettings = (config: unknown) => {
  if (!config || typeof config !== 'object') return;
  const misplaced = (['projectName', 'region'] as const).filter((key) => Object.hasOwn(config, key));
  if (misplaced.length) {
    throw new TypeError(
      `Declare ${misplaced.map((key) => `\`${key}\``).join(' and ')} in the first argument of defineConfig instead of returning it from the callback: ${SETTINGS_FORM}.`
    );
  }
};

/** The settings a loaded `defineConfig` result declares, or undefined for `defineConfig(fn)` and any other value. */
export const getConfigSettings = (value: unknown): Readonly<ConfigSettings> | undefined =>
  typeof value === 'function'
    ? (Reflect.get(value, configSettingsSymbol) as Readonly<ConfigSettings> | undefined)
    : undefined;

/**
 * Define a Stacktape TypeScript configuration. Export the result as the module's default export.
 *
 * Declare the project name and region in the settings object so commands need only `--stage`:
 *
 * ```ts
 * export default defineConfig({ projectName: 'my-app', region: 'eu-west-1' }, ({ stage }) => ({ resources: {} }));
 * ```
 */
export function defineConfig<const Settings extends ConfigSettings>(
  settings: Settings,
  configFn: (params: GetConfigParamsWithSettings<Settings>) => AuthoringStacktapeConfig
): DefinedStacktapeConfig;
export function defineConfig(configFn: (params: GetConfigParams) => AuthoringStacktapeConfig): DefinedStacktapeConfig;
export function defineConfig(
  settingsOrFn: ConfigSettings | ((params: GetConfigParams) => AuthoringStacktapeConfig),
  configFn?: (params: GetConfigParamsWithSettings) => AuthoringStacktapeConfig
): DefinedStacktapeConfig {
  if (typeof settingsOrFn === 'function') {
    if (configFn !== undefined) {
      throw new TypeError(`Pass the project settings object first and the config function second: ${SETTINGS_FORM}.`);
    }
    return (params) => {
      const config = settingsOrFn({ ...params, isProd: isProductionStageName(params.stage ?? '') });
      rejectReturnedSettings(config);
      return compileAuthoringConfig(config);
    };
  }
  const settings = validateConfigSettings(settingsOrFn);
  if (typeof configFn !== 'function') {
    throw new TypeError(`The second argument of defineConfig must be the config function: ${SETTINGS_FORM}.`);
  }
  const defined = (params: ConfigRunParams): CompiledStacktapeConfig => {
    const config = configFn({
      ...params,
      isProd: isProductionStageName(params.stage ?? ''),
      projectName: params.projectName || settings.projectName,
      region: params.region || settings.region
    } as GetConfigParamsWithSettings);
    rejectReturnedSettings(config);
    const compiled = compileAuthoringConfig(config);
    // The serializable config carries the declared settings like a YAML config does, so tooling and the CLI read the
    // project name in one place.
    return { ...compiled, config: { ...settings, ...compiled.config } as StacktapeConfig };
  };
  Object.defineProperty(defined, configSettingsSymbol, { value: settings, enumerable: false });
  return defined as DefinedStacktapeConfig;
}

export const isCompiledStacktapeConfig = (value: unknown): value is CompiledStacktapeConfig =>
  value !== null &&
  typeof value === 'object' &&
  (value as Partial<CompiledStacktapeConfig>).format === 'stacktape-compiled-config' &&
  (value as Partial<CompiledStacktapeConfig>).version === 1;

/** Any object; its properties are read by name. */
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';

/** The key of each resource in `resources` and of each script in `scripts`. */
type ReferenceNames = ReadonlyMap<unknown, string>;

const collectReferenceNames = ({ resources, scripts }: AuthoringStacktapeConfig): ReferenceNames => {
  const names = new Map<unknown, string>();
  for (const [name, script] of Object.entries(scripts ?? {})) {
    // One script may be registered under two names. Both run the same thing, so a reference uses the first.
    if (script !== null && typeof script === 'object' && !names.has(script)) names.set(script, name);
  }
  for (const [name, resource] of Object.entries(resources ?? {})) {
    if (!isBaseResource(resource)) {
      continue;
    }
    const previousName = names.get(resource);
    if (previousName !== undefined && previousName !== name) {
      throw new Error(
        `The same Stacktape resource instance cannot be registered as both "${previousName}" and "${name}".`
      );
    }
    names.set(resource, name);
  }
  return names;
};

const getRegisteredResourceName = (resource: BaseResource, names: ReferenceNames): string => {
  const name = names.get(resource);
  if (name === undefined) {
    throw new Error(
      'A Stacktape resource is referenced but is not registered in the returned `resources` object. Add the resource there and use its object key as its name.'
    );
  }
  return name;
};

const getRegisteredScriptName = (script: unknown, names: ReferenceNames): string => {
  const name = names.get(script);
  if (name === undefined) {
    throw new Error(
      'A Stacktape script is referenced as `scriptName` but is not registered in the returned `scripts` object. Add the script there and use its object key as its name.'
    );
  }
  return name;
};

/**
 * Compiles the TypeScript authoring model into the serializable configuration consumed by the CLI and keeps
 * executable CloudFormation transforms in an explicit side channel.
 */
export const compileAuthoringConfig = (config: AuthoringStacktapeConfig): CompiledStacktapeConfig => {
  if (!config || typeof config !== 'object') {
    throw new TypeError('A Stacktape configuration factory must return an object.');
  }

  const names = collectReferenceNames(config);

  // Second pass: transform the config
  const result: Record<string, unknown> = {};
  const transforms: Record<string, ResourceTransform> = {};
  let finalTransform: FinalTransform | null = null;
  for (const key in config) {
    if (key === 'resources') {
      const compiledResources = transformResourceDefinitions(config[key], names);
      result[key] = compiledResources.resources;
      Object.assign(transforms, compiledResources.transforms);
    } else if (key === 'scripts') {
      // Scripts are also transformed as definitions
      result[key] = transformScriptDefinitions(config[key], names);
    } else if (key === 'finalTransform') {
      if (config.finalTransform !== undefined && typeof config.finalTransform !== 'function') {
        throw new TypeError('Stacktape config finalTransform must be a function.');
      }
      finalTransform = config.finalTransform ?? null;
    } else {
      result[key] = transformValue((config as unknown as Record<string, unknown>)[key], names);
    }
  }
  return {
    format: 'stacktape-compiled-config',
    version: 1,
    config: result as unknown as StacktapeConfig,
    transforms,
    finalTransform
  };
};

/** Convert an authored configuration to its serializable form for converters and other tooling. */
export const transformConfigWithResources = (config: AuthoringStacktapeConfig): StacktapeConfig =>
  compileAuthoringConfig(config).config;

/**
 * Transforms environment object to array format. A list is already in that format, but its values may be references.
 */
const transformEnvironment = (env: unknown, names: ReferenceNames): unknown => {
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    return transformValue(env, names);
  }

  // Convert { KEY: value } to [{ name: 'KEY', value }]
  return Object.entries(env).map(([name, value]) => ({
    name,
    value: transformValue(value, names)
  }));
};

/** Transforms a concise secret map to the runtime container shape. */
const transformSecrets = (secrets: unknown, names: ReferenceNames): unknown => {
  if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) {
    return transformValue(secrets, names);
  }

  return Object.entries(secrets).map(([name, valueFrom]) => ({
    name,
    valueFrom: transformValue(valueFrom, names)
  }));
};

/**
 * Transforms resource definitions (values in the resources object)
 */
const transformResourceDefinitions = (
  resources: AuthoringStacktapeConfig['resources'],
  names: ReferenceNames
): { resources: Record<string, unknown> | undefined; transforms: Record<string, ResourceTransform> } => {
  if (!resources || typeof resources !== 'object') {
    return { resources, transforms: {} };
  }

  const result: Record<string, unknown> = {};
  const collectedTransforms: Record<string, ResourceTransform> = {};
  for (const key in resources) {
    const resource = resources[key];
    if (isBaseResource(resource)) {
      const type = resource[getTypeSymbol]();
      const authoredProperties = resource[getPropertiesSymbol]();
      let overrides: unknown;
      let transforms: unknown;
      let properties = authoredProperties;
      if (authoredProperties && typeof authoredProperties === 'object' && !Array.isArray(authoredProperties)) {
        const authoredPropertiesWithoutTransforms = { ...authoredProperties };
        if ('overrides' in authoredPropertiesWithoutTransforms) {
          overrides = authoredPropertiesWithoutTransforms.overrides;
          delete authoredPropertiesWithoutTransforms.overrides;
        }
        if ('transforms' in authoredPropertiesWithoutTransforms) {
          transforms = authoredPropertiesWithoutTransforms.transforms;
          delete authoredPropertiesWithoutTransforms.transforms;
        }
        properties = authoredPropertiesWithoutTransforms;
      }
      const compiledOverrides =
        isRecord(overrides) && !Array.isArray(overrides)
          ? transformOverridesToLogicalNames(key, type, overrides)
          : overrides;
      const compiledTransforms =
        isRecord(transforms) && !Array.isArray(transforms)
          ? transformTransformsToLogicalNames(key, type, transforms)
          : transforms;
      result[key] = {
        type,
        properties: transformValue(properties, names),
        ...(compiledOverrides !== undefined && { overrides: transformValue(compiledOverrides, names) })
      };
      collectResourceTransforms(compiledTransforms, collectedTransforms, key);
    } else {
      const transformedResource = transformValue(resource, names);
      if (isRecord(transformedResource) && transformedResource.transforms !== undefined) {
        collectResourceTransforms(transformedResource.transforms, collectedTransforms, key);
        delete transformedResource.transforms;
      }
      result[key] = transformedResource;
    }
  }
  return { resources: result, transforms: collectedTransforms };
};

const collectResourceTransforms = (
  transforms: unknown,
  collectedTransforms: Record<string, ResourceTransform>,
  resourceName: string
): void => {
  if (transforms === undefined) {
    return;
  }
  if (transforms === null || typeof transforms !== 'object' || Array.isArray(transforms)) {
    throw new TypeError(`Transforms for resource "${resourceName}" must be an object of functions.`);
  }
  for (const [logicalName, transform] of Object.entries(transforms)) {
    if (typeof transform !== 'function') {
      throw new TypeError(`Transform "${logicalName}" for resource "${resourceName}" must be a function.`);
    }
    collectedTransforms[logicalName] = transform as ResourceTransform;
  }
};

/**
 * Transforms script definitions (values in the scripts object)
 */
const transformScriptDefinitions = (scripts: unknown, names: ReferenceNames): unknown => {
  if (!scripts || !isRecord(scripts)) {
    return scripts;
  }

  const result: Record<string, unknown> = {};
  for (const key in scripts) {
    const script = scripts[key];
    if (isBaseTypeProperties(script)) {
      result[key] = {
        type: script.type,
        properties: transformValue(script.properties, names)
      };
    } else {
      result[key] = transformValue(script, names);
    }
  }
  return result;
};

const transformValue = (value: unknown, names: ReferenceNames = new Map()): unknown => {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    const rewrittenDirective = rewriteEmbeddedDirectivesToCfFormat(value);
    if (rewrittenDirective !== null) {
      return rewrittenDirective;
    }
  }

  // Transform ResourceParamReference
  if (isResourceParamReference(value)) {
    const resource = value[getReferencedResourceSymbol]();
    const param = value[getReferencedParamSymbol]();
    return `$ResourceParam('${getRegisteredResourceName(resource, names)}','${param}')`;
  }

  if (isDeferredCfFormat(value)) {
    return resolveDeferredCfFormat(value, (reference) => transformValue(reference, names));
  }

  // Transform BaseResource references (not definitions) to resourceName
  // This handles cases like connectTo: [database]
  if (isBaseResource(value)) {
    return getRegisteredResourceName(value, names);
  }

  // Transform BaseTypeProperties (engines, packaging, events) to plain object
  if (isBaseTypeProperties(value)) {
    // Handle type-only classes (no properties)
    if (!('properties' in value) || value.properties === undefined) {
      return { type: value.type };
    }
    return {
      type: value.type,
      properties: transformValue(value.properties, names)
    };
  }

  // Transform Alarm class to plain object
  if (isAlarm(value)) {
    const result: Record<string, unknown> = {
      trigger: transformValue(value.trigger, names)
    };
    if (value.evaluation !== undefined) {
      result.evaluation = transformValue(value.evaluation, names);
    }
    if (value.notificationChannels !== undefined) {
      result.notificationChannels = transformValue(value.notificationChannels, names);
    }
    if (value.includeInHistory !== undefined) {
      result.includeInHistory = value.includeInHistory;
    }
    if (value.description !== undefined) {
      result.description = value.description;
    }
    return result;
  }

  // Transform arrays
  if (Array.isArray(value)) {
    return value.map((item) => transformValue(item, names));
  }

  // Transform objects
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const key in value) {
      // Special handling for authoring-friendly environment and secret maps.
      if (key === 'environment' || key === 'injectEnvironment') {
        result[key] = transformEnvironment(value[key], names);
      } else if (key === 'secrets') {
        result[key] = transformSecrets(value[key], names);
      } else if (key === 'scriptName' && (isBaseTypeProperties(value[key]) || names.has(value[key]))) {
        result[key] = getRegisteredScriptName(value[key], names);
      } else {
        result[key] = transformValue(value[key], names);
      }
    }
    return result;
  }

  return value;
};

const RUNTIME_DIRECTIVE_NAMES = new Set(['ResourceParam', 'CfResourceParam', 'Secret', 'CfFormat', 'CfStackOutput']);

const rewriteEmbeddedDirectivesToCfFormat = (value: string): string | null => {
  const embeddedDirectives = getEmbeddedDirectives(value);
  if (embeddedDirectives.length === 0) {
    return null;
  }

  const onlyDirective = embeddedDirectives.length === 1 ? embeddedDirectives[0] : undefined;
  if (onlyDirective?.startPos === 0 && onlyDirective.endPos === value.length) {
    return null;
  }

  let interpolatedString = '';
  let currentPos = 0;
  embeddedDirectives.forEach(({ startPos, endPos }) => {
    interpolatedString += `${value.slice(currentPos, startPos)}{}`;
    currentPos = endPos;
  });
  interpolatedString += value.slice(currentPos);

  const escapedInterpolatedString = interpolatedString
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');

  const directiveArgs = embeddedDirectives.map(({ definition }) => definition).join(', ');
  const hasRuntimeDirective = embeddedDirectives.some(({ name }) => RUNTIME_DIRECTIVE_NAMES.has(name));
  const formatDirectiveName = hasRuntimeDirective ? 'CfFormat' : 'Format';
  return `$${formatDirectiveName}('${escapedInterpolatedString}', ${directiveArgs})`;
};
