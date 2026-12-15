import type { JSDocComment } from './types';
import { dirname, join, relative } from 'node:path';
import { RESOURCES_CONVERTIBLE_TO_CLASSES } from '@stacktape/config-authoring/class-config';
import { REFERENCE_TARGETS } from '@stacktape/config-authoring/reference-targets';
import { CONFIG_AUTHORING_PACKAGE_SRC_PATH, CONFIG_PACKAGE_SRC_PATH } from 'src/config/project-paths';
import * as ts from 'typescript';
import { extractJSDocFromNode } from './jsdoc-extractor';

/**
 * The options of the authored configuration and the classes that stand for them.
 *
 * An option is an alternative written as `{ type: '...', properties?: ... }`: a resource, a packaging, an event, an
 * alarm trigger. This module walks every position reachable from `StacktapeConfig` with the TypeScript checker, finds
 * the class of each option in `type-properties.ts` (or `resources.ts`) and fails when there is none. The published
 * declarations and the map the YAML converter uses are generated from the result, so they cannot miss an option.
 *
 * An object whose own fields sit next to `type` (`{ type: 'ec2', instanceSize: '...' }`) is not an option: there is
 * nothing to put into a constructor that the plain object does not already say.
 */

const TYPE_PROPERTIES_PATH = join(CONFIG_AUTHORING_PACKAGE_SRC_PATH, 'type-properties.ts');
const FIX_COMMAND = 'pnpm --filter @stacktape/cli generate';

/** Classes that stand for an option the configuration no longer accepts. Each needs the reason it is still exported. */
const CLASSES_WITHOUT_OPTION: Record<string, string> = {
  IotIntegration:
    'Published in v4.0, before `iot` was removed from the events a function accepts. Configs may import it.'
};

/**
 * Properties that look like the name of a resource or script of the same config but are not, with the reason. A key is
 * a property name, or `Owner.property` when the same name is a reference elsewhere.
 */
const NOT_REFERENCES: Record<string, string> = {
  'AgentCoreBrowserProps.recording.bucketName': 'The physical name of any S3 bucket in the account.',
  alarmName: 'Names an alarm. Alarms are not entries of `resources`.',
  argName: 'A Docker build argument.',
  channelName: 'A notification channel created in the Stacktape Console.',
  configurationSetName: 'An SES configuration set that exists outside the config.',
  containerName: 'A container of the same workload. Containers are items of a list, without an object of their own.',
  dbName: 'The database created inside the server.',
  domainName: 'A DNS name.',
  eventSourceName: 'An event source of an AWS partner.',
  executeScript: 'A path to a script file.',
  exportName: 'An export of a JavaScript module.',
  handlerFunction: 'An export of the entry file.',
  headerName: 'An HTTP header.',
  masterUserName: 'A database user.',
  originDomainName: 'A DNS name.',
  paramName: 'A URL query parameter.',
  projectName: 'A Stacktape project: this one, or the one that owns a shared VPC.',
  smsDisplayName: 'The sender shown on a text message.',
  topicName: 'A Kafka topic.',
  userName: 'A database user.',
  vendorName: 'The vendor of a managed firewall rule group.'
};

const OPTION_FIELDS = new Set(['type', 'properties', 'overrides']);
/** The marker the converter's map uses for a property that names a resource or a script. */
const REFERENCE = '@reference';

export type ConfigOptionClass = {
  className: string;
  typeValue: string;
  /** The authored interface, for example `SqsIntegration`. The published declarations use the same name. */
  interfaceName: string;
  /** Name of the interface of `properties`; undefined when the option has none. */
  propsType: string | undefined;
  propertiesOptional: boolean;
  description: JSDocComment;
};

export type ConfigOptionsModel = {
  classes: ConfigOptionClass[];
  /** Class → its `type` and the objects that describe its properties. */
  classMap: Record<string, { type: string; properties: string[] }>;
  /** Object → property → the classes and objects accepted there. `*` is any key. */
  objectMap: ObjectMap;
  /** The objects written as `new Alarm({ ... })`. An alarm has no `type`, so its class cannot be found by one. */
  alarmObjects: string[];
  /** Classes accepted as entries of `scripts`. */
  scriptClasses: string[];
};

type ObjectMap = Record<string, Record<string, string[]>>;

const isStringLiteral = (type: ts.Type): type is ts.StringLiteralType => type.isStringLiteral();

const typeMembers = (type: ts.Type): ts.Type[] => (type.isUnion() ? type.types : [type]);

const pascalCase = (value: string) =>
  value
    .split(/[^A-Za-z0-9]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

/** Replaces the text of a source file. Tests use it to try a change of the model without writing it. */
type EditSource = (fileName: string, text: string) => string;

const createAuthoringProgram = (editSource?: EditSource): ts.Program => {
  const packagePath = dirname(CONFIG_AUTHORING_PACKAGE_SRC_PATH);
  const { config, error } = ts.readConfigFile(join(packagePath, 'tsconfig.json'), ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, ' '));
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, packagePath);
  const host = ts.createCompilerHost(options);
  if (editSource) {
    const { readFile } = ts.sys;
    host.getSourceFile = (fileName, languageVersion) => {
      const text = readFile(fileName);
      return text === undefined
        ? undefined
        : ts.createSourceFile(fileName, editSource(fileName, text), languageVersion, true);
    };
  }
  return ts.createProgram([TYPE_PROPERTIES_PATH, join(CONFIG_PACKAGE_SRC_PATH, 'config.ts')], options, host);
};

const moduleSymbolOf = (program: ts.Program, path: string): ts.Symbol => {
  const sourceFile = program.getSourceFile(path);
  const symbol = sourceFile && program.getTypeChecker().getSymbolAtLocation(sourceFile);
  if (!symbol) throw new Error(`${path} is not a module of the configuration program.`);
  return symbol;
};

const isAlarmBase = (type: ts.Type): boolean => type.symbol?.name === 'AlarmDefinitionBase';

const interfaceDeclarationOf = (type: ts.Type): ts.InterfaceDeclaration | undefined =>
  type.symbol?.declarations?.find(ts.isInterfaceDeclaration);

type DeclaredClass = ConfigOptionClass & {
  optionType: ts.Type;
  /** Further interfaces the class stands for (`AlsoUsedFor`). */
  alsoUsedFor: ts.Type[];
};

/** Reads `export class X extends optionClass<Interface>()('type') {}` for every class of type-properties.ts. */
const readDeclaredClasses = (program: ts.Program): DeclaredClass[] => {
  const checker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(TYPE_PROPERTIES_PATH);
  if (!sourceFile) throw new Error(`Cannot read ${TYPE_PROPERTIES_PATH}.`);

  return sourceFile.statements.filter(ts.isClassDeclaration).map((declaration) => {
    const className = declaration.name?.text ?? '';
    const base = declaration.heritageClauses?.[0]?.types[0]?.expression;
    const factory = base && ts.isCallExpression(base) ? base.expression : undefined;
    const typeArgument = base && ts.isCallExpression(base) ? base.arguments[0] : undefined;
    if (
      !factory ||
      !ts.isCallExpression(factory) ||
      !factory.typeArguments?.length ||
      !typeArgument ||
      !ts.isStringLiteral(typeArgument)
    ) {
      throw new Error(
        `type-properties.ts: write ${className} as \`export class ${className} extends optionClass<Interface>()('type') {}\`.`
      );
    }
    const [optionType, ...alsoUsedFor] = factory.typeArguments.map((node) => checker.getTypeFromTypeNode(node));
    const option = interfaceDeclarationOf(optionType);
    if (!option) {
      throw new Error(`type-properties.ts: ${className} must name an interface exported from @stacktape/config.`);
    }
    const member = (name: string) =>
      option.members.find(
        (candidate): candidate is ts.PropertySignature =>
          ts.isPropertySignature(candidate) && candidate.name.getText() === name
      );
    const properties = member('properties');
    if (properties && !(properties.type && ts.isTypeReferenceNode(properties.type))) {
      throw new Error(`${option.name.text}.properties must be a named interface, so its type can be published.`);
    }
    const typeMember = member('type');
    const description = extractJSDocFromNode(option) ?? (typeMember && extractJSDocFromNode(typeMember));
    if (!description) {
      throw new Error(`Document ${option.name.text} with JSDoc. It is the documentation of the class ${className}.`);
    }
    return {
      className,
      typeValue: typeArgument.text,
      interfaceName: option.name.text,
      propsType: properties && (properties.type as ts.TypeReferenceNode).typeName.getText(),
      propertiesOptional: properties?.questionToken !== undefined,
      description,
      optionType,
      alsoUsedFor: alsoUsedFor.flatMap(typeMembers)
    };
  });
};

const RESOURCE_TYPE_PATTERN = new RegExp(
  `\`(?:${RESOURCES_CONVERTIBLE_TO_CLASSES.map(({ resourceType }) => resourceType).join('|')})\``
);

/** Whether a text property reads like the name of something in the same config. Deliberately broad: see NOT_REFERENCES. */
const looksLikeReference = (property: string, documentation: string): boolean =>
  // Capitalized properties belong to CloudFormation, IAM and state machines, which know nothing of Stacktape names.
  /^[a-z]/.test(property) &&
  (/(?:Name|Names|Resource|Resources|Function|Functions|Script)$/.test(property) ||
    /\bnames? of (?:a|an|the|another) [^.]*(?:resource|script)\b/i.test(documentation) ||
    (/\bname\b/i.test(documentation) && RESOURCE_TYPE_PATTERN.test(documentation)) ||
    /\bresources?\b[^.]*\bby name\b/i.test(documentation));

export const analyzeConfigOptions = (editSource?: EditSource): ConfigOptionsModel => {
  const program = createAuthoringProgram(editSource);
  const checker = program.getTypeChecker();
  const classes = readDeclaredClasses(program);
  const problems = new Map<string, string>();
  const usedClasses = new Set<string>();
  const usedReferences = new Set<string>();
  const usedExplanations = new Set<string>();

  const classMap: ConfigOptionsModel['classMap'] = {};
  const objectMap: ConfigOptionsModel['objectMap'] = {};
  const objectNames = new Map<ts.Type, string>();
  const alarmObjects = new Set<string>();
  const classNames = new Set(
    [...classes, ...RESOURCES_CONVERTIBLE_TO_CLASSES].map(({ className }) => className as string)
  );

  const objectNameOf = (type: ts.Type, owner: string): string => {
    const known = objectNames.get(type);
    if (known) return known;
    const declared = interfaceDeclarationOf(type)?.name.text;
    let name = declared ?? owner;
    for (let index = 2; objectMap[name] || classNames.has(name); index++) name = `${declared ?? owner}#${index}`;
    objectNames.set(type, name);
    return name;
  };

  const describeMissingClass = (type: ts.Type, typeValue: string, path: string): string => {
    const declaration = interfaceDeclarationOf(type);
    if (path === 'resources.*') {
      return [
        `The resource \`type: '${typeValue}'\` has no class.`,
        `  Add it to RESOURCES_CONVERTIBLE_TO_CLASSES in packages/config-authoring/src/class-config.ts and to packages/config-authoring/src/resources.ts.`
      ].join('\n');
    }
    if (!declaration) {
      return [
        `\`${path}\` accepts \`type: '${typeValue}'\`, described by an inline type.`,
        '  Give the alternative its own exported interface in packages/config/src, then add its class.'
      ].join('\n');
    }
    const interfaceName = declaration.name.text;
    const source = declaration.getSourceFile().fileName;
    const single = typeMembers(checker.getTypeOfSymbol(type.getProperty('type')!)).length === 1;
    const className = single ? interfaceName : `${interfaceName}${pascalCase(typeValue)}`;
    const module = relative(CONFIG_PACKAGE_SRC_PATH, source).replace(/\.ts$/, '');
    return [
      `\`${path}\` accepts \`type: '${typeValue}'\` (${interfaceName} in packages/config/src/${module}.ts), but no class stands for it.`,
      '  Add one line to packages/config-authoring/src/type-properties.ts, next to its siblings and named like them:',
      `    export class ${className} extends optionClass<${pascalCase(module)}.${interfaceName}>()('${typeValue}') {}`,
      `  where ${pascalCase(module)} is \`import type * as ${pascalCase(module)} from '@stacktape/config/${module}'\`.`,
      `  Document the interface with JSDoc: it becomes the class's documentation. Then run \`${FIX_COMMAND}\`.`
    ].join('\n');
  };

  /** The `type` values of an option, or undefined when the object is not one. */
  const optionTypesOf = (properties: ts.Symbol[]): string[] | undefined => {
    const discriminator = properties.find((property) => property.name === 'type');
    if (!discriminator || properties.some((property) => !OPTION_FIELDS.has(property.name))) return undefined;
    const values = typeMembers(checker.getTypeOfSymbol(discriminator));
    return values.every(isStringLiteral) ? values.map((value) => value.value) : undefined;
  };

  const classFor = (type: ts.Type, typeValue: string, path: string): string | undefined => {
    if (path === 'resources.*') {
      return RESOURCES_CONVERTIBLE_TO_CLASSES.find(({ resourceType }) => resourceType === typeValue)?.className;
    }
    const declaration = interfaceDeclarationOf(type);
    return classes.find(
      (candidate) =>
        candidate.typeValue === typeValue &&
        declaration !== undefined &&
        [candidate.optionType, ...candidate.alsoUsedFor].some(
          (option) => interfaceDeclarationOf(option) === declaration
        )
    )?.className;
  };

  const visitOption = (type: ts.Type, typeValues: string[], path: string): string[] => {
    const propertiesSymbol = checker.getPropertyOfType(type, 'properties');
    const propertiesNames = propertiesSymbol
      ? visitPosition(
          checker.getTypeOfSymbol(propertiesSymbol),
          `${path}.properties`,
          `${interfaceDeclarationOf(type)?.name.text ?? path}.properties`
        )
      : [];
    return typeValues.flatMap((typeValue) => {
      const className = classFor(type, typeValue, path);
      if (!className) {
        problems.set(`${type.symbol?.name} ${typeValue}`, describeMissingClass(type, typeValue, path));
        return [];
      }
      usedClasses.add(className);
      const ownOption = classes.find((candidate) => candidate.className === className)?.optionType ?? type;
      // With two interfaces for one class, the class's own one describes its properties.
      if (interfaceDeclarationOf(ownOption) === interfaceDeclarationOf(type)) {
        classMap[className] = { type: typeValue, properties: propertiesNames };
      }
      return [className];
    });
  };

  const visitProperty = (owner: string, property: ts.Symbol, path: string): string[] => {
    const type = checker.getTypeOfSymbol(property);
    const acceptsText = typeMembers(type)
      .flatMap((member) =>
        checker.isArrayType(member) ? checker.getTypeArguments(member as ts.TypeReference) : member
      )
      .some((member) => member.flags & ts.TypeFlags.String);
    if (acceptsText) {
      const explanation = [`${owner}.${property.name}`, property.name].find((key) => key in NOT_REFERENCES);
      if (explanation) {
        usedExplanations.add(explanation);
      } else if (property.name === 'connectTo' || property.name in REFERENCE_TARGETS) {
        usedReferences.add(property.name);
        return [REFERENCE];
      } else if (
        looksLikeReference(property.name, ts.displayPartsToString(property.getDocumentationComment(checker)))
      ) {
        problems.set(
          `${owner}.${property.name}`,
          [
            `\`${path}\` (${owner}.${property.name}) reads like the name of a resource or script of the same config, so TypeScript configs should accept the object.`,
            `  If it is one, add \`${property.name}\` to REFERENCE_TARGETS in packages/config-authoring/src/reference-targets.ts with what it accepts.`,
            '  If not, add it to NOT_REFERENCES in apps/cli/scripts/code-generation/config-options.ts with the reason.'
          ].join('\n')
        );
      }
    }
    return visitPosition(type, path, `${owner}.${property.name}`);
  };

  /** Names of the classes and objects a position accepts, describing each object on its first visit. */
  const visitPosition = (type: ts.Type, path: string, owner: string): string[] => [
    ...new Set(
      typeMembers(type).flatMap((member) => {
        if (checker.isArrayType(member) || checker.isTupleType(member)) {
          return checker
            .getTypeArguments(member as ts.TypeReference)
            .flatMap((item) => visitPosition(item, path, owner));
        }
        const isObject = (member.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0;
        if (!isObject || member.getCallSignatures().length) return [];
        const properties = checker.getPropertiesOfType(member);
        const optionTypes = optionTypesOf(properties);
        if (optionTypes) return visitOption(member, optionTypes, path);

        const alreadyDescribed = objectNames.has(member);
        const name = objectNameOf(member, owner);
        if (!alreadyDescribed) {
          if (member.isClassOrInterface() && checker.getBaseTypes(member).some(isAlarmBase)) alarmObjects.add(name);
          const description: Record<string, string[]> = {};
          objectMap[name] = description;
          for (const property of properties) {
            description[property.name] = visitProperty(
              name,
              property,
              path ? `${path}.${property.name}` : property.name
            );
          }
          for (const index of checker.getIndexInfosOfType(member)) {
            description['*'] = visitPosition(index.type, `${path}.*`, `${name}.*`);
          }
        }
        return [name];
      })
    )
  ];

  const root = checker
    .getExportsOfModule(moduleSymbolOf(program, join(CONFIG_PACKAGE_SRC_PATH, 'config.ts')))
    .find((symbol) => symbol.name === 'StacktapeConfig');
  if (!root) throw new Error('@stacktape/config does not export StacktapeConfig.');
  visitPosition(checker.getDeclaredTypeOfSymbol(root), '', 'StacktapeConfig');

  // The other direction. It also means that a walk that finds nothing cannot pass.
  for (const className of classNames) {
    if (usedClasses.has(className) === className in CLASSES_WITHOUT_OPTION) {
      problems.set(
        className,
        usedClasses.has(className)
          ? `${className} stands for an option the configuration accepts. Remove it from CLASSES_WITHOUT_OPTION.`
          : `${className} stands for an option nothing in StacktapeConfig accepts. Remove the class, or explain it in CLASSES_WITHOUT_OPTION in apps/cli/scripts/code-generation/config-options.ts.`
      );
    }
  }
  for (const key of Object.keys(REFERENCE_TARGETS).filter((name) => !usedReferences.has(name))) {
    problems.set(key, `REFERENCE_TARGETS lists \`${key}\`, but no property of StacktapeConfig has that name.`);
  }
  for (const key of Object.keys(NOT_REFERENCES).filter((name) => !usedExplanations.has(name))) {
    problems.set(key, `NOT_REFERENCES explains \`${key}\`, but no text property of StacktapeConfig has that name.`);
  }
  if (problems.size) {
    throw new Error(
      `The configuration model and its TypeScript classes do not match:\n\n${[...problems.values()].join('\n\n')}`
    );
  }

  return {
    classes: classes.map(({ optionType: _, alsoUsedFor: __, ...definition }) => definition),
    ...withoutUnusedObjects(classMap, objectMap),
    alarmObjects: [...alarmObjects].toSorted(),
    scriptClasses: objectMap['StacktapeConfig.scripts']?.['*'] ?? []
  };
};

/** Drops objects that contain no class and no reference at any depth: the converter writes those as they are. */
const withoutUnusedObjects = (
  classMap: ConfigOptionsModel['classMap'],
  objectMap: ObjectMap
): Pick<ConfigOptionsModel, 'classMap' | 'objectMap'> => {
  const useful = new Set([REFERENCE, ...Object.keys(classMap)]);
  for (let previousSize = 0; previousSize !== useful.size;) {
    previousSize = useful.size;
    for (const [name, properties] of Object.entries(objectMap)) {
      if (Object.values(properties).some((accepted) => accepted.some((item) => useful.has(item)))) useful.add(name);
    }
  }
  const keepUseful = (names: string[]) => names.filter((name) => useful.has(name));
  const describedByClasses = new Set<string>();
  const usedObjects: ObjectMap = {};
  const keepObject = (name: string) => {
    const properties = objectMap[name];
    if (!properties || usedObjects[name] || !useful.has(name)) return;
    const entries = Object.entries(properties).map(([key, names]) => [key, keepUseful(names)] as const);
    usedObjects[name] = Object.fromEntries(entries.filter(([, names]) => names.length));
    for (const [, names] of entries) for (const item of names) keepObjectOrClass(item);
  };
  const keepObjectOrClass = (name: string) => {
    const definition = classMap[name];
    if (!definition) return keepObject(name);
    if (describedByClasses.has(name)) return;
    describedByClasses.add(name);
    for (const item of definition.properties) keepObject(item);
  };
  keepObject('StacktapeConfig');

  const sorted = <Value>(record: Record<string, Value>): Record<string, Value> =>
    Object.fromEntries(Object.entries(record).sort(([left], [right]) => (left < right ? -1 : 1)));
  return {
    classMap: sorted(
      Object.fromEntries(
        Object.entries(classMap).map(([name, { type, properties }]) => [
          name,
          { type, properties: keepUseful(properties) }
        ])
      )
    ),
    objectMap: sorted(usedObjects)
  };
};

let cachedModel: ConfigOptionsModel | undefined;

/** The analysis of the repository's model, computed once per process. */
export const getConfigOptions = (): ConfigOptionsModel => (cachedModel ??= analyzeConfigOptions());

const linePerEntry = (record: Record<string, unknown>): string =>
  `{\n${Object.entries(record)
    .map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`)
    .join(',\n')}\n}`;

/** The map `packages/config-authoring` converts YAML with. */
export const renderConfigClassesModule = (): string => {
  const { classMap, objectMap, alarmObjects } = getConfigOptions();
  return `/**
 * The classes and references of the authored configuration, by position. Generated from \`StacktapeConfig\` by
 * \`${FIX_COMMAND}\`; do not edit.
 */

/** Class → its \`type\` and the objects of CONFIG_OBJECTS that describe its properties. */
export const CONFIG_CLASSES: Record<string, { type: string; properties: string[] }> = ${linePerEntry(classMap)};

/**
 * Object → property → what the property accepts: classes, other objects, or \`${REFERENCE}\` for the name of a resource or
 * script. The property \`*\` is any key. Properties without any of these are left out.
 */
export const CONFIG_OBJECTS: Record<string, Record<string, string[]>> = ${linePerEntry(objectMap)};

/** The objects of CONFIG_OBJECTS written as \`new Alarm({ ... })\`. */
export const ALARM_OBJECTS: string[] = ${JSON.stringify(alarmObjects)};
`;
};
