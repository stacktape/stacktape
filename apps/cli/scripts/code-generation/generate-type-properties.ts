import type { ConfigOptionClass } from './config-options';
import type { JSDocComment } from './types';
import { getConfigOptions } from './config-options';

const formatConstructorJSDoc = ({ description, tags }: JSDocComment): string =>
  [
    '  /**',
    ...description.split('\n').map((line) => `   * ${line}`),
    ...tags.map(({ tag, value }) => (value ? `   * @${tag} ${value}` : `   * @${tag}`)),
    '   */'
  ].join('\n');

/** Props of the `scripts` classes. The package declares its own versions of them, which accept resource objects. */
export const getScriptPropsTypes = (): string[] => {
  const { classes, scriptClasses } = getConfigOptions();
  return classes.flatMap(({ className, propsType }) =>
    propsType && scriptClasses.includes(className) ? [propsType] : []
  );
};

const propertiesTypeFor = ({ interfaceName, propsType, propertiesOptional }: ConfigOptionClass): string => {
  if (propsType && getScriptPropsTypes().includes(propsType)) return propsType;
  const properties = `import('./plain').${interfaceName}['properties']`;
  return propertiesOptional ? `NonNullable<${properties}>` : properties;
};

const classDeclarationFor = (definition: ConfigOptionClass): string => {
  const { className, typeValue, propsType, propertiesOptional, description } = definition;
  const constructorDocs = formatConstructorJSDoc(description);
  if (!propsType) {
    return `
export declare class ${className} extends BaseTypeOnly<'${typeValue}'> {
${constructorDocs}
  constructor();
  readonly type: '${typeValue}';
}`;
  }
  const properties = `WithAuthoringNamedResourceReferences<${propertiesTypeFor(definition)}>`;
  if (propertiesOptional) {
    return `
export declare class ${className} extends BaseTypeOnly<'${typeValue}'> {
${constructorDocs}
  constructor(properties?: ${properties});
  readonly type: '${typeValue}';
  readonly properties?: ${properties};
}`;
  }
  return `
export declare class ${className} extends BaseTypeProperties<'${typeValue}', ${properties}> {
${constructorDocs}
  constructor(properties: ${properties});
  readonly type: '${typeValue}';
}`;
};

/** Declarations of every class in `packages/config-authoring/src/type-properties.ts`. */
export const generateTypePropertiesClassDeclarations = (): string =>
  getConfigOptions().classes.map(classDeclarationFor).join('\n');

/**
 * The `*Props` types of the classes, exported from `stacktape/types`. Those `plain.d.ts` declares under the same name
 * are re-exported; for those it inlines, the package exports an alias of the option's `properties`.
 */
export const getTypePropertiesExports = (plainTypeNames: ReadonlySet<string>) => {
  const scriptPropsTypes = getScriptPropsTypes();
  const interfaceOfProps = new Map(
    getConfigOptions().classes.flatMap(({ propsType, interfaceName }) =>
      propsType && !scriptPropsTypes.includes(propsType) ? [[propsType, interfaceName] as const] : []
    )
  );
  return {
    reexportedNames: [...interfaceOfProps.keys()].filter((name) => plainTypeNames.has(name)),
    aliases: [...interfaceOfProps]
      .filter(([name]) => !plainTypeNames.has(name))
      .map(([name, interfaceName]) => `export type ${name} = import('./plain').${interfaceName}['properties'];`)
      .join('\n')
  };
};
