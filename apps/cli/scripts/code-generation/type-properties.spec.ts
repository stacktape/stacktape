import { describe, expect, test } from 'bun:test';
import { getConfigOptions } from './config-options';
import { generateTypePropertiesClassDeclarations, getScriptPropsTypes } from './generate-type-properties';

/**
 * The `type`/`properties` classes the npm package publishes.
 *
 * `IotIntegrationProps` used to have no declaration anywhere, so the generator had a compatibility branch that
 * emitted `constructor(properties: Record<string, unknown>)` for it. `@stacktape/config` owns the authored
 * declaration now and `plain.d.ts` generates it, so the branch was stale: it kept publishing a class that
 * accepted anything while the type next to it described `{ sql, sqlVersion? }`.
 */
const classDeclarations = generateTypePropertiesClassDeclarations();

/** The declaration block for one generated type-properties class. */
const classBlockFor = (className: string) => {
  const block = classDeclarations
    .split('export declare class ')
    .find((candidate) => candidate.startsWith(`${className} extends`));
  if (!block) throw new Error(`No generated class declaration for ${className}.`);
  return block;
};

describe('type-properties classes take their authored props', () => {
  test('IotIntegration constructs from the real IotIntegrationProps', () => {
    const iot = classBlockFor('IotIntegration');

    expect(iot).toContain(
      "constructor(properties: WithAuthoringNamedResourceReferences<import('./plain').IotIntegration['properties']>)"
    );
    expect(iot).toContain("readonly type: 'iot'");
    expect(iot).not.toContain('Record<string, unknown>');
  });

  test('no generated class falls back to an untyped properties bag', () => {
    // The invariant the IoT branch broke. A props type with no declaration should be fixed at its source
    // rather than published as a class that accepts anything.
    expect(classDeclarations).not.toContain('Record<string, unknown>');
  });

  test('every class with properties takes them from the published plain declarations', () => {
    // Scripts are the exception: the package declares their props itself, so `connectTo` accepts resources.
    expect(getScriptPropsTypes()).toEqual([
      'LocalScriptProps',
      'BastionScriptProps',
      'LocalScriptWithBastionTunnelingProps'
    ]);
    for (const { className, interfaceName, propsType, propertiesOptional } of getConfigOptions().classes) {
      if (!propsType || getScriptPropsTypes().includes(propsType)) continue;
      const properties = `import('./plain').${interfaceName}['properties']`;
      expect(classBlockFor(className), `${className} should construct from ./plain`).toContain(
        propertiesOptional
          ? `constructor(properties?: WithAuthoringNamedResourceReferences<NonNullable<${properties}>>)`
          : `constructor(properties: WithAuthoringNamedResourceReferences<${properties}>)`
      );
    }
  });

  test('every class carries the documentation of its option', () => {
    expect(classBlockFor('SlackIntegration')).toContain('#### Notify a Slack channel with the bot token');
    expect(classDeclarations).not.toContain('* Create a ');
  });

  test('a class takes the properties of its option, or nothing when the option has none', () => {
    expect(classBlockFor('HttpApiIntegration')).toContain(
      "extends BaseTypeProperties<'http-api-gateway', WithAuthoringNamedResourceReferences<import('./plain').HttpApiIntegration['properties']>>"
    );
    expect(classBlockFor('ContainerEfsMount')).toContain("import('./plain').ContainerEfsMount['properties']");
    expect(classBlockFor('LambdaEfsMount')).toContain("import('./plain').LambdaEfsMount['properties']");
    expect(classBlockFor('LambdaS3FilesMount')).toContain("import('./plain').LambdaS3FilesMount['properties']");
    expect(classBlockFor('SqsQueueNotEmptyTrigger')).toContain("extends BaseTypeOnly<'sqs-queue-not-empty'>");
  });
});
