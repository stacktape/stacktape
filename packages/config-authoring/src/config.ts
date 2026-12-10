import { getEmbeddedDirectives } from './directive-expressions.js';
import { CHILD_RESOURCES } from './child-resources.js';
import { getStpNameForResource } from '@stacktape/naming/stacktape-resource-names';
import { RESOURCES_CONVERTIBLE_TO_CLASSES } from './class-config.js';
import type { AlarmDefinitionBase, AlarmTrigger } from '@stacktape/config/alarms';
import type { StacktapeConfig } from '@stacktape/config';
import type { StacktapeResourceType } from '@stacktape/config/resource-types';
import type { StacktapeResourceDefinition } from '@stacktape/config/shared';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';

// Private symbols for internal methods - not accessible from outside
// Use Symbol.for() so it can be accessed across modules (crucial for npm package interop)
const getParamReferenceSymbol = Symbol.for('stacktape:getParamReference');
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
      'A Stacktape resource parameter reference cannot be converted to a string while the config is being authored. Pass it directly as a configuration value instead of interpolating it.'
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
export type AuthoringAlarmProps<Trigger extends AlarmTrigger = AlarmTrigger> = AlarmDefinitionBase & {
  trigger: WithAuthoringNamedResourceReferences<Trigger>;
};

export class Alarm<Trigger extends AlarmTrigger = AlarmTrigger> {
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
function flattenToDotNotation(obj: any, prefix = ''): Record<string, any> {
  const result: Record<string, any> = {};

  for (const key in obj) {
    const value = obj[key];
    const newKey = prefix ? `${prefix}.${key}` : key;

    // Check if value is a plain object (not array, not null, not special types)
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && value.constructor === Object) {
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
  values: Record<string, any>;
  operation: 'override' | 'transform';
  transformValue: (value: any, currentValue: any) => any;
}): Record<string, any> => {
  const propertyNameMap = new Map(
    (CHILD_RESOURCES[resourceType as StacktapeResourceType] || []).map((childResource) => [
      childResource.logicalName.name,
      childResource
    ])
  );
  const result: Record<string, any> = {};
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
    let logicalName: string;
    try {
      logicalName = childResource.logicalName(ownerName, ...(childResource.args ?? []));
    } catch {
      try {
        logicalName = childResource.logicalName();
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
function transformOverridesToLogicalNames(resourceName: string, resourceType: string, overrides: any): any {
  return transformChildResourceProperties({
    resourceName,
    resourceType,
    values: overrides,
    operation: 'override',
    transformValue: (value, currentValue = {}) => ({ ...currentValue, ...flattenToDotNotation(value) })
  });
}

/** Transform user-friendly transform property names to CloudFormation logical names. */
function transformTransformsToLogicalNames(resourceName: string, resourceType: string, transforms: any): any {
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

type AuthoringEnvironment = Record<string, string | number | boolean>;
type AuthoringSecrets = Record<string, string>;

/**
 * Property names whose string values identify another resource in the same Stacktape config.
 * `'*'` means that any resource can be referenced; otherwise the tuple is the accepted resource type.
 */
const RESOURCE_REFERENCE_TARGETS = {
  afterTrafficShiftFunction: ['function'],
  assumeRoleOfResource: '*',
  bastionResource: ['bastion'],
  beforeAllowTrafficFunction: ['function'],
  bucketName: ['bucket'],
  definitionName: ['custom-resource-definition'],
  efsFilesystemName: ['efs-filesystem'],
  eventBusName: ['event-bus'],
  function: ['function'],
  functionName: ['function'],
  httpApiGatewayName: ['http-api-gateway'],
  appsyncApiName: ['appsync-api'],
  websocketApiGatewayName: ['websocket-api-gateway'],
  kinesisStreamName: ['kinesis-stream'],
  kafkaClusterName: ['kafka-cluster'],
  loadBalancerName: ['application-load-balancer', 'network-load-balancer'],
  onOriginRequest: ['edge-lambda-function'],
  onOriginResponse: ['edge-lambda-function'],
  onRequest: ['edge-lambda-function'],
  onResponse: ['edge-lambda-function'],
  snsTopicName: ['sns-topic'],
  sqsQueueName: ['sqs-queue'],
  targetSqsQueueName: ['sqs-queue'],
  useBrowser: ['agentcore-browser'],
  useCodeInterpreter: ['agentcore-code-interpreter'],
  useFirewall: ['web-app-firewall'],
  useGateway: ['agentcore-gateway'],
  useMemory: ['agentcore-memory'],
  userAuthPoolName: ['user-auth-pool'],
  userPool: ['user-auth-pool'],
  userPoolName: ['user-auth-pool']
} as const satisfies Record<string, readonly StacktapeResourceType[] | '*'>;

export type ResourceReferencePropertyKey = keyof typeof RESOURCE_REFERENCE_TARGETS;

type ReferencedResourceType<Key extends ResourceReferencePropertyKey> =
  (typeof RESOURCE_REFERENCE_TARGETS)[Key] extends readonly StacktapeResourceType[]
    ? (typeof RESOURCE_REFERENCE_TARGETS)[Key][number]
    : StacktapeResourceType;

export const isResourceReferencePropertyKey = (
  key: string,
  resourceType?: string
): key is ResourceReferencePropertyKey =>
  Object.hasOwn(RESOURCE_REFERENCE_TARGETS, key) && !(key === 'bucketName' && resourceType === 'agentcore-browser');

type IsDirectResourceReference<
  Key,
  ResourceType extends StacktapeResourceType | undefined
> = Key extends ResourceReferencePropertyKey
  ? Key extends 'bucketName'
    ? ResourceType extends 'agentcore-browser'
      ? false
      : true
    : true
  : false;

export type WithAuthoringNamedResourceReferences<
  Value,
  ResourceType extends StacktapeResourceType | undefined = undefined
> = Value extends (...args: any[]) => unknown
  ? Value
  : Value extends readonly (infer Item)[]
    ? Array<WithAuthoringNamedResourceReferences<Item, ResourceType>>
    : Value extends object
      ? {
          [Key in keyof Value]: IsDirectResourceReference<Key, ResourceType> extends true
            ? Value[Key] extends string | undefined
              ? Value[Key] | BaseResource<ReferencedResourceType<Key & ResourceReferencePropertyKey>>
              : WithAuthoringNamedResourceReferences<Value[Key], ResourceType>
            : WithAuthoringNamedResourceReferences<Value[Key], ResourceType>;
        }
      : Value;

type WithAuthoringEnvironment<Value> = Value extends object
  ? Omit<Value, 'environment' | 'secrets'> &
      ('environment' extends keyof Value ? { environment?: AuthoringEnvironment } : Record<never, never>) &
      ('secrets' extends keyof Value ? { secrets?: AuthoringSecrets } : Record<never, never>)
  : Value;

type WithAuthoringArrayEnvironment<
  Properties,
  Key extends PropertyKey,
  Required extends boolean = false
> = Key extends keyof Properties
  ? Omit<Properties, Key> &
      (Required extends true
        ? {
            [CurrentKey in Key]: NonNullable<Properties[CurrentKey]> extends Array<infer Item>
              ? Array<WithAuthoringEnvironment<Item>>
              : Properties[CurrentKey];
          }
        : {
            [CurrentKey in Key]?: NonNullable<Properties[CurrentKey]> extends Array<infer Item>
              ? Array<WithAuthoringEnvironment<Item>>
              : Properties[CurrentKey];
          })
  : Properties;

type WithAuthoringObjectEnvironment<Properties, Key extends PropertyKey> = Key extends keyof Properties
  ? Omit<Properties, Key> & {
      [CurrentKey in Key]: WithAuthoringEnvironment<NonNullable<Properties[CurrentKey]>>;
    }
  : Properties;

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
> = Omit<Properties, 'connectTo' | 'environment' | 'injectEnvironment' | 'secrets'> &
  (HasAuthoringConnectTo<Properties, ResourceType> extends true
    ? { connectTo?: Array<string | AuthoringResourceReference<ResourceType>> }
    : Record<never, never>) &
  ('environment' extends keyof Properties ? { environment?: AuthoringEnvironment } : Record<never, never>) &
  ('secrets' extends keyof Properties ? { secrets?: AuthoringSecrets } : Record<never, never>) &
  ('injectEnvironment' extends keyof Properties ? { injectEnvironment?: AuthoringEnvironment } : Record<never, never>);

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

export type AuthoringResourceProps<Type extends StacktapeResourceType> = WithAuthoringObjectEnvironment<
  WithAuthoringArrayEnvironment<
    WithAuthoringArrayEnvironment<
      WithAuthoringResourceReferences<WithAuthoringNamedResourceReferences<ResourcePropertiesOf<Type>, Type>, Type>,
      'containers',
      true
    >,
    'sideContainers'
  >,
  'container'
> &
  (Type extends ResourcesWithoutCloudFormationCustomization ? Record<never, never> : AuthoringResourceCustomization);

/**
 * The object a `defineConfig` callback returns. The project name and region are not part of it: they are declared in
 * the settings object, the first argument of `defineConfig`, so the CLI can read them before it runs the callback.
 */
export type AuthoringStacktapeConfig = Omit<StacktapeConfig, 'resources' | 'scripts' | 'projectName' | 'region'> & {
  resources: Record<string, BaseResource | StacktapeResourceDefinition>;
  scripts?: Record<string, BaseTypeProperties | NonNullable<StacktapeConfig['scripts']>[string]>;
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

export type DefinedStacktapeConfig = (params: GetConfigParams) => CompiledStacktapeConfig;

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
      const config = settingsOrFn(params);
      rejectReturnedSettings(config);
      return compileAuthoringConfig(config);
    };
  }
  const settings = validateConfigSettings(settingsOrFn);
  if (typeof configFn !== 'function') {
    throw new TypeError(`The second argument of defineConfig must be the config function: ${SETTINGS_FORM}.`);
  }
  const defined = (params: GetConfigParams): CompiledStacktapeConfig => {
    const config = configFn({
      ...params,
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

type ResourceNames = ReadonlyMap<BaseResource, string>;

const collectResourceNames = (resources: AuthoringStacktapeConfig['resources']): ResourceNames => {
  const names = new Map<BaseResource, string>();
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

const getRegisteredResourceName = (resource: BaseResource, resourceNames: ResourceNames): string => {
  const name = resourceNames.get(resource);
  if (name === undefined) {
    throw new Error(
      'A Stacktape resource is referenced but is not registered in the returned `resources` object. Add the resource there and use its object key as its name.'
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

  const resourceNames = collectResourceNames(config.resources);

  // Second pass: transform the config
  const result: Record<string, unknown> = {};
  const transforms: Record<string, ResourceTransform> = {};
  let finalTransform: FinalTransform | null = null;
  for (const key in config) {
    if (key === 'resources') {
      const compiledResources = transformResourceDefinitions(config[key], resourceNames);
      result[key] = compiledResources.resources;
      Object.assign(transforms, compiledResources.transforms);
    } else if (key === 'scripts') {
      // Scripts are also transformed as definitions
      result[key] = transformScriptDefinitions(config[key], resourceNames);
    } else if (key === 'finalTransform') {
      if (config.finalTransform !== undefined && typeof config.finalTransform !== 'function') {
        throw new TypeError('Stacktape config finalTransform must be a function.');
      }
      finalTransform = config.finalTransform ?? null;
    } else {
      result[key] = transformValue((config as unknown as Record<string, unknown>)[key], resourceNames);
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
 * Transforms environment object to array format
 */
const transformEnvironment = (env: any, resourceNames: ResourceNames): any => {
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    return env;
  }

  // Convert { KEY: value } to [{ name: 'KEY', value }]
  return Object.entries(env).map(([name, value]) => ({
    name,
    value: transformValue(value, resourceNames)
  }));
};

/** Transforms a concise secret map to the runtime container shape. */
const transformSecrets = (secrets: any, resourceNames: ResourceNames): any => {
  if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) {
    return secrets;
  }

  return Object.entries(secrets).map(([name, valueFrom]) => ({
    name,
    valueFrom: transformValue(valueFrom, resourceNames)
  }));
};

/**
 * Transforms resource definitions (values in the resources object)
 */
const transformResourceDefinitions = (
  resources: AuthoringStacktapeConfig['resources'],
  resourceNames: ResourceNames
): { resources: StacktapeConfig['resources']; transforms: Record<string, ResourceTransform> } => {
  if (!resources || typeof resources !== 'object') {
    return { resources: resources as unknown as StacktapeConfig['resources'], transforms: {} };
  }

  const result: any = {};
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
        overrides && typeof overrides === 'object' && !Array.isArray(overrides)
          ? transformOverridesToLogicalNames(key, type, overrides)
          : overrides;
      const compiledTransforms =
        transforms && typeof transforms === 'object' && !Array.isArray(transforms)
          ? transformTransformsToLogicalNames(key, type, transforms)
          : transforms;
      result[key] = {
        type,
        properties: transformValue(properties, resourceNames),
        ...(compiledOverrides !== undefined && { overrides: transformValue(compiledOverrides, resourceNames) })
      };
      collectResourceTransforms(compiledTransforms, collectedTransforms, key);
    } else {
      const transformedResource = transformValue(resource, resourceNames);
      if (transformedResource?.transforms !== undefined) {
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
const transformScriptDefinitions = (scripts: any, resourceNames: ResourceNames): any => {
  if (!scripts || typeof scripts !== 'object') {
    return scripts;
  }

  const result: any = {};
  for (const key in scripts) {
    const script = scripts[key];
    if (isBaseTypeProperties(script)) {
      result[key] = {
        type: script.type,
        properties: transformValue(script.properties, resourceNames)
      };
    } else {
      result[key] = transformValue(script, resourceNames);
    }
  }
  return result;
};

const transformValue = (value: any, resourceNames: ResourceNames = new Map()): any => {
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
    return `$ResourceParam('${getRegisteredResourceName(resource, resourceNames)}','${param}')`;
  }

  // Transform BaseResource references (not definitions) to resourceName
  // This handles cases like connectTo: [database]
  if (isBaseResource(value)) {
    return getRegisteredResourceName(value, resourceNames);
  }

  // Transform BaseTypeProperties (engines, packaging, events) to plain object
  if (isBaseTypeProperties(value)) {
    // Handle type-only classes (no properties)
    if (!('properties' in value) || value.properties === undefined) {
      return { type: value.type };
    }
    return {
      type: value.type,
      properties: transformValue(value.properties, resourceNames)
    };
  }

  // Transform Alarm class to plain object
  if (isAlarm(value)) {
    const result: any = {
      trigger: transformValue(value.trigger, resourceNames)
    };
    if (value.evaluation !== undefined) {
      result.evaluation = transformValue(value.evaluation, resourceNames);
    }
    if (value.notificationChannels !== undefined) {
      result.notificationChannels = transformValue(value.notificationChannels, resourceNames);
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
    return value.map((item) => transformValue(item, resourceNames));
  }

  // Transform objects
  if (typeof value === 'object') {
    const result: any = {};
    for (const key in value) {
      // Special handling for authoring-friendly environment and secret maps.
      if (key === 'environment' || key === 'injectEnvironment') {
        result[key] = transformEnvironment(value[key], resourceNames);
      } else if (key === 'secrets') {
        result[key] = transformSecrets(value[key], resourceNames);
      } else {
        result[key] = transformValue(value[key], resourceNames);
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
