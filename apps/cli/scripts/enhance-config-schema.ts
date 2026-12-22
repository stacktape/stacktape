import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { JsonSchemaGenerator } from 'typescript-json-schema';
import { CONFIG_SCHEMA_PATH, JSON_SCHEMAS_FOLDER_PATH } from 'src/config/project-paths';
import { logInfo, logSuccess } from '@scripts/support/logging';
import { writeJSON } from 'fs-extra';
import { marked } from 'marked';
import { getJsonSchemaGenerator } from './code-generation/utils';
import { stripExampleMarkersInSchema } from './code-generation/strip-example-markers';

type JsonSchema = {
  definitions?: Record<string, unknown>;
  [key: string]: unknown;
};

export const ENHANCED_CONFIG_SCHEMA_PATH = join(JSON_SCHEMAS_FOLDER_PATH, 'enhanced-config-schema.json');

// These public configuration shapes are documented directly but are not reachable from StacktapeConfig.
const DOCUMENTATION_ONLY_DEFINITIONS = [
  { definitionName: 'AlarmDefinition', generatorSymbol: 'AlarmDefinition' },
  { definitionName: 'LogForwardingBase', generatorSymbol: 'LogForwardingBase' }
] as const;

const addDocumentationOnlyDefinitions = ({
  schema,
  generator
}: {
  schema: JsonSchema;
  generator: JsonSchemaGenerator;
}) => {
  schema.definitions ??= {};

  for (const { definitionName, generatorSymbol } of DOCUMENTATION_ONLY_DEFINITIONS) {
    const supplementalSchema = generator.getSchemaForSymbol(generatorSymbol) as JsonSchema;
    Object.assign(schema.definitions, supplementalSchema.definitions ?? {});
    const { definitions: _nestedDefinitions, $schema: _schemaVersion, ...definition } = supplementalSchema;
    schema.definitions[definitionName] = definition;
  }

  // Supplemental definitions have not passed through the canonical schema's marker cleanup.
  stripExampleMarkersInSchema(schema);
};

const renderMarkdown = (source: string) => marked.parse(source.replace('####', ''), { async: false }).trim();

const enhanceDescriptions = (node: unknown): void => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach(enhanceDescriptions);
    return;
  }

  const record = node as Record<string, unknown>;
  // A union of literals of different types (`boolean | 'production'`) has only an `enum`.
  if (
    (record.type || record.$ref || record.anyOf || Array.isArray(record.enum)) &&
    typeof record.description === 'string'
  ) {
    const [shortDescription = '', ...longDescriptionParts] = record.description.split('---');
    const longDescription = longDescriptionParts.join('---');
    record._MdxDesc = {
      sd: renderMarkdown(shortDescription),
      ...(longDescription ? { ld: renderMarkdown(longDescription) } : {})
    };
  }

  Object.values(record).forEach(enhanceDescriptions);
};

export const enhanceConfigSchema = async ({
  schema,
  generator,
  outputPath = ENHANCED_CONFIG_SCHEMA_PATH
}: {
  schema?: JsonSchema;
  generator?: JsonSchemaGenerator;
  outputPath?: string;
} = {}): Promise<JsonSchema> => {
  logInfo('Enhancing config schema for documentation...');
  const baseSchema = schema ?? (JSON.parse(await readFile(CONFIG_SCHEMA_PATH, 'utf-8')) as JsonSchema);
  const enhancedSchema = structuredClone(baseSchema);
  addDocumentationOnlyDefinitions({
    schema: enhancedSchema,
    generator: generator ?? (await getJsonSchemaGenerator())
  });
  enhanceDescriptions(enhancedSchema);
  await mkdir(dirname(outputPath), { recursive: true });
  await writeJSON(outputPath, enhancedSchema);
  logSuccess(`Enhanced config schema saved to ${outputPath}.`);
  return enhancedSchema;
};

if (import.meta.main) {
  enhanceConfigSchema().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
