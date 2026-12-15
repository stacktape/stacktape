import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  CONFIG_CLASSES_PATH,
  CONFIG_SCHEMA_PATH,
  LLM_DOCS_FOLDER_PATH,
  STARTER_PROJECTS_METADATA_FOLDER_NAME
} from 'src/config/project-paths';
import { logSuccess } from '@scripts/support/logging';
import { assertGeneratedDirectoryCurrent, assertGeneratedFileCurrent } from './generation/generated-files';
import { renderConfigClassesModule } from './code-generation/config-options';
import { getJsonSchemaGenerator } from './code-generation/utils';
import { enhanceConfigSchema } from './enhance-config-schema';
import { generateLlmDocs } from './generate-llm-docs';
import { generateSchemas } from './generate-schemas';
import { generateStarterProjectsMetadata } from './generate-starter-projects-metadata';

const FIX_COMMAND = 'pnpm --filter @stacktape/cli generate';

/** Fails when an option of the configuration has no class: see code-generation/config-options.ts. */
const generateConfigClasses = async (path: string) => {
  const source = renderConfigClassesModule();
  await mkdir(dirname(path), { recursive: true });
  // Other tasks of the same build read this module, so an unchanged one is left alone.
  const current = await readFile(path, 'utf8').catch(() => undefined);
  if (current !== source) await writeFile(path, source);
};

export const generateCommittedArtifacts = async () => {
  await generateConfigClasses(CONFIG_CLASSES_PATH);
  const generator = await getJsonSchemaGenerator();
  const schema = await generateSchemas({ jsonSchemaGenerator: generator });
  await enhanceConfigSchema({ generator, schema });
  await Promise.all([generateLlmDocs(), generateStarterProjectsMetadata({ distFolderPath: process.cwd() })]);
};

export const checkCommittedArtifacts = async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'stacktape-committed-artifacts-'));
  const configClassesPath = join(temporaryDirectory, 'config-classes.ts');
  const configSchemaPath = join(temporaryDirectory, 'config-schema.json');
  const schemaDirectory = join(temporaryDirectory, 'schemas');
  const zodSchemaPath = join(schemaDirectory, 'validate-config-zod.ts');
  const enhancedConfigSchemaPath = join(schemaDirectory, 'enhanced-config-schema.json');
  const apiReferenceDataPath = join(schemaDirectory, 'api-reference-data.json');
  const llmDocsDirectory = join(temporaryDirectory, 'llm-docs');

  try {
    await generateConfigClasses(configClassesPath);
    const generator = await getJsonSchemaGenerator();
    const schema = await generateSchemas({
      configSchemaPath,
      jsonSchemaGenerator: generator,
      zodSchemaPath
    });
    await enhanceConfigSchema({ generator, outputPath: enhancedConfigSchemaPath, schema });
    const starterMetadataPath = await generateStarterProjectsMetadata({ distFolderPath: temporaryDirectory });
    await generateLlmDocs({ apiReferenceDataPath, enhancedConfigSchemaPath, outputDirectory: llmDocsDirectory });

    const checks = await Promise.allSettled([
      assertGeneratedFileCurrent({
        actualPath: CONFIG_CLASSES_PATH,
        expectedPath: configClassesPath,
        label: 'Classes of the TypeScript configuration',
        fixCommand: FIX_COMMAND
      }),
      assertGeneratedFileCurrent({
        actualPath: CONFIG_SCHEMA_PATH,
        expectedPath: configSchemaPath,
        label: 'Stacktape config JSON schema',
        fixCommand: FIX_COMMAND
      }),
      assertGeneratedDirectoryCurrent({
        actualDirectory: join(process.cwd(), '@generated', 'schemas'),
        expectedDirectory: schemaDirectory,
        label: 'CLI schema artifacts',
        fixCommand: FIX_COMMAND
      }),
      assertGeneratedFileCurrent({
        actualPath: join(process.cwd(), STARTER_PROJECTS_METADATA_FOLDER_NAME),
        expectedPath: starterMetadataPath,
        label: 'Starter project metadata',
        fixCommand: FIX_COMMAND
      }),
      assertGeneratedDirectoryCurrent({
        actualDirectory: LLM_DOCS_FOLDER_PATH,
        expectedDirectory: llmDocsDirectory,
        label: 'LLM documentation corpus',
        fixCommand: FIX_COMMAND
      })
    ]);
    const failures = checks.flatMap((result) =>
      result.status === 'rejected'
        ? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
        : []
    );
    if (failures.length > 0) throw new Error(failures.join('\n\n'));
    logSuccess('All committed CLI-generated artifacts are current.');
  } finally {
    await rm(temporaryDirectory, { force: true, recursive: true });
  }
};

if (import.meta.main) {
  const operation = process.argv.includes('--check') ? checkCommittedArtifacts() : generateCommittedArtifacts();
  operation.catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
