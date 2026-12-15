import { ALARM_OBJECTS, CONFIG_CLASSES, CONFIG_OBJECTS } from '../generated/config-classes.js';
import { RESOURCES_CONVERTIBLE_TO_CLASSES, type ResourceDefinition } from './class-config.js';
import { getEmbeddedDirectives, isDirectiveExpression } from './directive-expressions.js';
import { REFERENCE_TARGETS } from './reference-targets.js';
import { REFERENCEABLE_PARAMS } from './resource-metadata.js';

/**
 * Writes a parsed configuration as a `stacktape.ts` file. Which class stands at which position, and which strings name
 * a resource or a script, comes from the map generated from the configuration model. A value no class can express, such
 * as a directive in place of an object, is written as the plain value it is: plain objects are valid everywhere.
 */

type PlainObject = Record<string, unknown>;

/** A resource or script declared as a constant of the generated file. */
type Declaration = { variable: string; type: string; kind: 'resource' | 'script' };

/** What the writer needs to know about the surroundings of a value. */
type Context = {
  imports: Set<string>;
  resources: ReadonlyMap<string, Declaration>;
  scripts: ReadonlyMap<string, Declaration>;
  /** Called with the name of every resource written as a variable. */
  onResourceUse?: (name: string) => void;
  /** Type of the resource being written; undefined in scripts and top-level fields. */
  resourceType?: string;
  /** Whether `environment` lists are Stacktape's own, and not those of a CloudFormation resource. */
  isStacktapeModel: boolean;
};

type Entry = [key: string, code: string];

const REFERENCE = '@reference';
const INLINE_LIST_WIDTH = 100;
const ALARM_CLASS = 'Alarm';
const ALARM_FIELDS = new Set(['trigger', 'evaluation', 'notificationChannels', 'includeInHistory', 'description']);
const SETTINGS_KEYS = ['projectName', 'region'] as const;

/** Names the generated file cannot declare: words TypeScript reserves there, and what the file may import. */
const UNAVAILABLE_VARIABLES = new Set([
  ...'arguments await break case catch class const continue debugger default delete do else enum eval export extends'.split(
    ' '
  ),
  ...'false finally for function if implements import in instanceof interface let new null package private'.split(' '),
  ...'protected public return static super switch this throw true try typeof undefined var void while with yield'.split(
    ' '
  ),
  ...Object.keys(CONFIG_CLASSES),
  ALARM_CLASS,
  'defineConfig',
  '$CfFormat'
]);

const isPlainObject = (value: unknown): value is PlainObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isIdentifier = (value: string): boolean => /^[A-Za-z_$][\w$]*$/.test(value);

const writeKey = (key: string): string => (isIdentifier(key) ? key : JSON.stringify(key));

/** `{ jobs }` for `{ jobs: jobs }`, but not for `{ true: true }`. */
const isShorthand = (key: string, code: string): boolean =>
  key === code && isIdentifier(key) && !['true', 'false', 'null'].includes(key);

const indented = (code: string): string => code.replace(/\n(?=[^\n])/g, '\n  ');

const writeObject = (entries: Entry[]): string =>
  entries.length
    ? `{\n  ${entries
        .map(([key, code]) => indented(isShorthand(key, code) ? key : `${writeKey(key)}: ${code}`))
        .join(',\n  ')}\n}`
    : '{}';

const writeList = (items: string[]): string => {
  const inline = `[${items.join(', ')}]`;
  const isShort = !inline.includes('\n') && inline.length <= INLINE_LIST_WIDTH;
  return isShort ? inline : `[\n  ${items.map(indented).join(',\n  ')}\n]`;
};

/** `$ResourceParam('database', 'host')` → `database.host`, when that resource is declared and has the property. */
const writeResourceParam = (directive: string, context: Context): string | undefined => {
  const [, , name = '', , param = ''] =
    directive.match(/^\$ResourceParam\(\s*(['"])([\w-]+)\1\s*,\s*(['"])([\w-]+)\3\s*\)$/) ?? [];
  const resource = context.resources.get(name);
  const params: ReadonlyArray<{ name: string }> =
    (REFERENCEABLE_PARAMS as Partial<Record<string, ReadonlyArray<{ name: string }>>>)[resource?.type ?? ''] ?? [];
  if (!resource || !params.some((candidate) => candidate.name === param)) return undefined;
  context.onResourceUse?.(name);
  return `${resource.variable}.${param}`;
};

/** The text with `{}` in place of each directive. */
const withPlaceholders = (value: string, directives: Array<{ startPos: number; endPos: number }>): string =>
  directives.reduceRight((text, { startPos, endPos }) => `${text.slice(0, startPos)}{}${text.slice(endPos)}`, value);

/** `https://$ResourceParam('api', 'domain')/health` → `$CfFormat('https://{}/health', api.domain)`. */
const writeFormattedText = (value: string, context: Context): string | undefined => {
  // The text is either spelled out, or already the first argument of a `$CfFormat` with only directives after it.
  const call = isDirectiveExpression(value) && value.match(/^\$CfFormat\(\s*(['"])([^'"\\]*)\1\s*,([^]*)\)$/);
  const source = call ? (call[3] ?? '') : value;
  const directives = getEmbeddedDirectives(source);
  const remainder = withPlaceholders(source, directives);
  // Arguments of another kind, and text that needs escaping or has a placeholder of its own, stay as they are.
  const isSupported = call
    ? /^\s*\{\}(?:\s*,\s*\{\})*\s*$/.test(remainder)
    : !source.includes('{}') && !/['"\\\r\n\t]/.test(remainder);
  if (!isSupported) return undefined;
  const resourceParams = directives.map(({ definition }) => writeResourceParam(definition, context));
  if (!resourceParams.some((param) => param !== undefined)) return undefined;
  context.imports.add('$CfFormat');
  const values = directives.map(({ definition }, index) => resourceParams[index] ?? JSON.stringify(definition));
  return `$CfFormat(${[JSON.stringify(call ? call[2] : remainder), ...values].join(', ')})`;
};

/** Other directives stay strings, so the CLI resolves their original syntax in its own phase. */
const writeString = (value: string, context: Context): string => {
  if (!value.includes('$ResourceParam(')) return JSON.stringify(value);
  return writeResourceParam(value, context) ?? writeFormattedText(value, context) ?? JSON.stringify(value);
};

const RESOURCE_CLASSES = CONFIG_OBJECTS['StacktapeConfig.resources']?.['*'] ?? [];
const SCRIPT_CLASSES = CONFIG_OBJECTS['StacktapeConfig.scripts']?.['*'] ?? [];

const classOfType = (type: unknown, accepted: string[]): string | undefined =>
  accepted.find((className) => CONFIG_CLASSES[className]?.type === type);

const connectableTypesOf = (resourceType: string | undefined): Set<string> => {
  const definitions: readonly ResourceDefinition[] = RESOURCES_CONVERTIBLE_TO_CLASSES;
  const classNames = new Set(
    definitions
      .filter((definition) => resourceType === undefined || definition.resourceType === resourceType)
      .flatMap((definition) => definition.canConnectTo ?? [])
  );
  return new Set(
    definitions.filter(({ className }) => classNames.has(className)).map((definition) => definition.resourceType)
  );
};

/** The variable of the resource or script a string names, when the property accepts that object. */
const writeReference = (property: string, name: string, context: Context): string | undefined => {
  const targets: readonly string[] | '*' | 'script' =
    property === 'connectTo'
      ? [...connectableTypesOf(context.resourceType)]
      : REFERENCE_TARGETS[property as keyof typeof REFERENCE_TARGETS];
  if (targets === 'script') return context.scripts.get(name)?.variable;
  const resource = context.resources.get(name);
  if (!resource || (targets !== '*' && !targets.includes(resource.type))) return undefined;
  context.onResourceUse?.(name);
  return resource.variable;
};

const writeReferences = (property: string, value: unknown, context: Context): string => {
  if (Array.isArray(value)) return writeList(value.map((item) => writeReferences(property, item, context)));
  const reference = typeof value === 'string' ? writeReference(property, value, context) : undefined;
  return reference ?? writeValue(value, [], context);
};

/** `[{ name, value }]` as the `{ NAME: value }` object TypeScript configs use, when the object says the same. */
const writeEnvironment = (value: unknown, context: Context): string | undefined => {
  if (!Array.isArray(value) || !value.length) return undefined;
  const names = new Set<unknown>();
  for (const item of value) {
    const isVariable =
      isPlainObject(item) &&
      Object.keys(item).length === 2 &&
      typeof item.name === 'string' &&
      // A number as a key would move to the front of the object.
      !/^\d+$/.test(item.name) &&
      ['string', 'number', 'boolean'].includes(typeof item.value);
    if (!isVariable || names.has(item.name)) return undefined;
    names.add(item.name);
  }
  return writeObject(
    (value as Array<{ name: string; value: unknown }>).map((item) => [item.name, writeValue(item.value, [], context)])
  );
};

const propertyEntries = (value: PlainObject, accepted: string[], context: Context): Entry[] => {
  const descriptions = accepted.map((name) => CONFIG_OBJECTS[name] ?? {});
  return Object.entries(value).map(([key, item]) => {
    const acceptedHere = descriptions.flatMap((properties) => properties[key] ?? properties['*'] ?? []);
    if (acceptedHere.includes(REFERENCE)) return [key, writeReferences(key, item, context)];
    const isEnvironment = context.isStacktapeModel && (key === 'environment' || key === 'injectEnvironment');
    const environment = isEnvironment ? writeEnvironment(item, context) : undefined;
    return [key, environment ?? writeValue(item, acceptedHere, context)];
  });
};

const writeProperties = (value: PlainObject, accepted: string[], context: Context): string =>
  writeObject(propertyEntries(value, accepted, context));

/** `new SqsIntegration({ ... })` for an option that has nothing but a type and properties. */
const writeOption = (value: PlainObject, accepted: string[], context: Context): string | undefined => {
  const className = classOfType(value.type, accepted);
  const hasOtherFields = Object.keys(value).some((key) => key !== 'type' && key !== 'properties');
  const { properties } = value;
  if (!className || hasOtherFields || (properties !== undefined && !isPlainObject(properties))) return undefined;
  context.imports.add(className);
  const argument = isPlainObject(properties)
    ? writeProperties(properties, CONFIG_CLASSES[className]?.properties ?? [], context)
    : '';
  return `new ${className}(${argument})`;
};

const writeAlarm = (value: PlainObject, accepted: string[], context: Context): string | undefined => {
  const isAlarm =
    accepted.some((name) => ALARM_OBJECTS.includes(name)) &&
    isPlainObject(value.trigger) &&
    Object.keys(value).every((key) => ALARM_FIELDS.has(key));
  if (!isAlarm) return undefined;
  context.imports.add(ALARM_CLASS);
  return `new ${ALARM_CLASS}(${writeProperties(value, accepted, context)})`;
};

const writeValue = (value: unknown, accepted: string[], context: Context): string => {
  if (typeof value === 'string') return writeString(value, context);
  if (Array.isArray(value)) return writeList(value.map((item) => writeValue(item, accepted, context)));
  if (!isPlainObject(value)) return JSON.stringify(value);
  return (
    writeOption(value, accepted, context) ??
    writeAlarm(value, accepted, context) ??
    writeProperties(value, accepted, context)
  );
};

/** Whether `new X({ ... })` can say everything the entry says. A directive in place of an object is for YAML only. */
const fitsClass = (entry: PlainObject, kind: Declaration['kind']): boolean => {
  const { type: _, properties = {}, ...rest } = entry;
  const { overrides = {}, ...unknownFields } = rest;
  const hasOnlyKnownFields = Object.keys(kind === 'resource' ? unknownFields : rest).length === 0;
  return hasOnlyKnownFields && isPlainObject(properties) && isPlainObject(overrides);
};

/** Declares the entries of `resources` or `scripts` that fit a class, giving each a variable its name allows. */
const declareEntries = (
  entries: PlainObject,
  kind: Declaration['kind'],
  takenVariables: Set<string>
): Map<string, Declaration> => {
  const declarations = new Map<string, Declaration>();
  const accepted = kind === 'resource' ? RESOURCE_CLASSES : SCRIPT_CLASSES;
  for (const [name, entry] of Object.entries(entries)) {
    if (!isPlainObject(entry)) continue;
    const { type } = entry;
    if (typeof type !== 'string' || !classOfType(type, accepted)) {
      throw new Error(`Unknown ${kind} type: ${String(type)}`);
    }
    if (!fitsClass(entry, kind)) continue;
    const suffix = kind === 'resource' ? 'Resource' : 'Script';
    const base = isIdentifier(name) ? name : `_${name.replace(/[^\w$]/g, '_')}`;
    let variable = base;
    for (let attempt = 1; takenVariables.has(variable); attempt++) {
      variable = `${base}${suffix}${attempt > 1 ? attempt : ''}`;
    }
    takenVariables.add(variable);
    declarations.set(name, { variable, type, kind });
  }
  return declarations;
};

/** A resource that fits its class. YAML keeps `overrides` next to the properties, the class takes them along. */
const writeResource = (resource: PlainObject, context: Context): string => {
  const { type, properties, overrides } = resource as {
    type: string;
    properties?: PlainObject;
    overrides?: PlainObject;
  };
  const className = classOfType(type, RESOURCE_CLASSES);
  if (!className) throw new Error(`Unknown resource type: ${type}`);
  context.imports.add(className);
  const inner = { ...context, resourceType: type };
  const entries = propertyEntries(properties ?? {}, CONFIG_CLASSES[className]?.properties ?? [], inner);
  if (overrides) entries.push(['overrides', writeValue(overrides, [], { ...inner, isStacktapeModel: false })]);
  return `new ${className}(${writeObject(entries)})`;
};

/** Resource names in an order in which every resource follows the ones it uses. Cycles keep their original order. */
const orderByUse = (resources: PlainObject, context: Context): string[] => {
  const uses = new Map(
    [...context.resources.keys()].map((name) => {
      const used = new Set<string>();
      writeResource(resources[name] as PlainObject, {
        ...context,
        imports: new Set(),
        onResourceUse: (usedName) => used.add(usedName)
      });
      return [name, used] as const;
    })
  );
  const ordered = new Set<string>();
  const visited = new Set<string>();
  const visit = (name: string) => {
    if (visited.has(name)) return;
    visited.add(name);
    for (const used of uses.get(name) ?? []) visit(used);
    ordered.add(name);
  };
  for (const name of uses.keys()) visit(name);
  return [...ordered];
};

/** `resources` or `scripts` of the returned object: the variables, or a plain value for what has none. */
const writeRegistry = (entries: unknown, declarations: ReadonlyMap<string, Declaration>, context: Context): string =>
  isPlainObject(entries)
    ? writeObject(
        Object.entries(entries).map(([name, entry]) => [
          name,
          declarations.get(name)?.variable ?? writeValue(entry, [], context)
        ])
      )
    : writeValue(entries, [], context);

/** TypeScript source of a parsed configuration. */
export const renderTypescriptConfig = (config: PlainObject): string => {
  const imports = new Set(['defineConfig']);
  const takenVariables = new Set(UNAVAILABLE_VARIABLES);
  const resources = isPlainObject(config.resources) ? config.resources : {};
  const scripts = isPlainObject(config.scripts) ? config.scripts : {};
  const resourceDeclarations = declareEntries(resources, 'resource', takenVariables);
  const scriptDeclarations = declareEntries(scripts, 'script', takenVariables);

  const declared = new Map<string, Declaration>();
  const context: Context = { imports, resources: declared, scripts: scriptDeclarations, isStacktapeModel: true };
  const statements: string[] = [];
  // A resource is used by its variable only where that is already declared. In a cycle the other end keeps the name.
  for (const name of orderByUse(resources, { ...context, resources: resourceDeclarations })) {
    const declaration = resourceDeclarations.get(name)!;
    statements.push(`const ${declaration.variable} = ${writeResource(resources[name] as PlainObject, context)};`);
    declared.set(name, declaration);
  }
  const scriptStatements = [...scriptDeclarations].map(
    ([name, { variable }]) => `const ${variable} = ${writeValue(scripts[name], SCRIPT_CLASSES, context)};`
  );

  const returned: Entry[] = [];
  if (config.resources !== undefined) {
    returned.push(['resources', writeRegistry(config.resources, resourceDeclarations, context)]);
  }
  if (config.scripts !== undefined) {
    returned.push(['scripts', writeRegistry(config.scripts, scriptDeclarations, context)]);
  }
  for (const [key, value] of Object.entries(config)) {
    if (['resources', 'scripts', ...SETTINGS_KEYS].includes(key)) continue;
    const isStacktapeModel = key !== 'cloudformationResources';
    returned.push([
      key,
      writeValue(value, CONFIG_OBJECTS.StacktapeConfig?.[key] ?? [], { ...context, isStacktapeModel })
    ]);
  }

  // The project settings go in the first argument, where the CLI reads them without running the config.
  const settings = SETTINGS_KEYS.filter((key) => config[key] !== undefined).map(
    (key) => `${key}: ${JSON.stringify(config[key])}`
  );
  const body = [statements, scriptStatements, [`return ${writeObject(returned)};`]]
    .filter((group) => group.length)
    .map((group) => group.join('\n'))
    .join('\n\n');
  return [
    `import { ${[...imports].toSorted().join(', ')} } from 'stacktape';`,
    '',
    `export default defineConfig(${settings.length ? `{ ${settings.join(', ')} }, ` : ''}() => {`,
    `  ${indented(body)}`,
    '});'
  ].join('\n');
};
