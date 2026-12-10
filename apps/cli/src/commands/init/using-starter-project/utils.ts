import type { StarterProjectMetadata } from '@scripts/types';
import { join } from 'node:path';
import { tuiManager } from '@application-services/tui-manager';
import { DEFAULT_STARTER_PROJECT_TARGET_DIRECTORY } from '@config';
import { requiredSecrets } from '@stacktape/config-inference/compose/required-secrets';
import { shellQuote } from '../../../config/cli/public-names';
import { sortObjectKeys } from '@utils/misc';
import { stacktapePackageRange } from '@utils/versioning';
import { pathExists, readFile, readJson, readJSON, remove, writeFile, writeJson } from 'fs-extra';
import { cliCommand } from '../../../init/cli-command';
import { yamlConfigToTypeScript } from '../../../init/write-config';
import sortBy from 'lodash/sortBy';

/**
 * Leaves the starter with one config, in the chosen format.
 *
 * Most starters ship both `stacktape.yml` and `stacktape.ts`. A starter that ships only the YAML gets a TypeScript
 * config converted from it, so choosing TypeScript never deletes the only config the starter has.
 */
export const keepConfigInFormat = async ({
  absoluteProjectPath,
  chosenFormat
}: {
  absoluteProjectPath: string;
  chosenFormat: 'typescript' | 'yaml';
}) => {
  const yamlPath = join(absoluteProjectPath, 'stacktape.yml');
  const typescriptPath = join(absoluteProjectPath, 'stacktape.ts');
  const [chosenPath, otherPath] =
    chosenFormat === 'typescript' ? [typescriptPath, yamlPath] : [yamlPath, typescriptPath];
  if (chosenFormat === 'typescript' && !(await pathExists(typescriptPath)) && (await pathExists(yamlPath))) {
    await writeFile(typescriptPath, await yamlConfigToTypeScript(await readFile(yamlPath, 'utf8')));
  }
  if (await pathExists(chosenPath)) await remove(otherPath);
};

export const getAvailableStartersMetadata = async ({
  startersMetadataFilePath
}: {
  startersMetadataFilePath: string;
}) => {
  // const dirContents = (await readdir(startersDirectory)).filter((f) => f !== '.DS_store');
  // const res = await Promise.all(
  //   dirContents.map(async (item) => {
  //     const metadata: StarterProjectMetadata = await readJson(join(startersDirectory, item, '.metadata.json'));
  //     return metadata;
  //   })
  // );
  const startersMetadata: StarterProjectMetadata[] = await readJSON(startersMetadataFilePath);
  return sortBy(startersMetadata, ['projectType', 'isWebsite']);
};

export const adjustPackageJson = async ({
  absoluteProjectPath,
  metadata,
  stacktapeRange = stacktapePackageRange()
}: {
  absoluteProjectPath: string;
  metadata: StarterProjectMetadata;
  /** The `stacktape` dev dependency; the running CLI's own release by default. */
  stacktapeRange?: string;
}) => {
  const { hasPrisma } = metadata;
  const packageJsonPath = join(absoluteProjectPath, 'package.json');
  const packageJson = await readJson(packageJsonPath, { encoding: 'utf8' });
  const { dependencies, devDependencies, scripts, workspaces, overrides, pnpm, resolutions } = packageJson;

  const content = {
    name: metadata.starterProjectId,
    version: '1.0.0',
    private: true,
    ...(packageJson.type && { type: packageJson.type }),
    ...(workspaces && { workspaces }),
    ...(overrides && { overrides }),
    ...(pnpm && { pnpm }),
    ...(resolutions && { resolutions }),
    bugs: {
      url: 'https://github.com/stacktape/stacktape/issues'
    },
    author: 'Stacktape team <info@stacktape.com> (https://stacktape.com)',
    scripts: { ...scripts },
    dependencies: sortObjectKeys({
      ...(dependencies || {}),
      ...(hasPrisma && { '@prisma/client': '^6.7.0' })
    }),
    // Last, so it replaces the range a published starter's manifest already names.
    devDependencies: sortObjectKeys({
      ...(devDependencies || {}),
      stacktape: stacktapeRange
    })
  };

  return writeJson(packageJsonPath, content, { spaces: 2 });
};

/**
 * The commands that take a fresh starter to AWS, complete as printed: the secrets only the user has, then dev mode or a
 * deploy. The deploy generates database passwords itself, so they are not listed. A deploy goes to `dev`, the wizard's
 * first stage. Dev mode gets a stage of its own, because `deploy` refuses a stack `dev` created, and the other way round.
 */
export const starterCommands = ({
  projectName,
  region,
  awsAccount,
  resources,
  cli = cliCommand()
}: {
  projectName: string;
  region: string;
  awsAccount: string | undefined;
  resources: Record<string, unknown>;
  /** How a Stacktape command is typed on this machine (`npx stacktape`). */
  cli?: string;
}) => {
  const account = awsAccount === undefined ? '' : ` --aws-account ${shellQuote(awsAccount)}`;
  const stack = (stage: string) => `--project ${shellQuote(projectName)} --stage ${stage} --region ${region}${account}`;
  return {
    secrets: requiredSecrets(resources).map(
      (name) => `${cli} secret set ${shellQuote(name)} --region ${region}${account}`
    ),
    dev: `${cli} dev ${stack('local')}`,
    deploy: `${cli} deploy ${stack('dev')}`
  };
};

export const promptTargetDirectory = async (): Promise<string> => {
  const targetDirectory = await tuiManager.promptText({
    message: `Where to create the project? ${tuiManager.colorize('gray', '(use "." for current directory)')}`,
    placeholder: DEFAULT_STARTER_PROJECT_TARGET_DIRECTORY,
    defaultValue: DEFAULT_STARTER_PROJECT_TARGET_DIRECTORY
  });
  return targetDirectory === '' ? DEFAULT_STARTER_PROJECT_TARGET_DIRECTORY : targetDirectory;
};

const addTsConfig = async ({
  metadata,
  absoluteProjectPath
}: {
  metadata: Pick<StarterProjectMetadata, 'hasNextJs' | 'hasReact' | 'hasTypescript' | 'isWebsite' | 'tags'>;
  absoluteProjectPath: string;
}) => {
  const { hasTypescript, isWebsite, hasReact, hasNextJs } = metadata;

  if (hasTypescript) {
    const tsConfig = {
      compilerOptions: {
        target: 'ES2022',
        lib: ['ES2023', ...(isWebsite || metadata.tags.includes('Puppeteer') ? ['DOM', 'DOM.Iterable'] : [])],
        module: 'ESNext',
        moduleResolution: 'bundler',
        allowImportingTsExtensions: false,
        noEmit: true,
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        skipLibCheck: true,
        esModuleInterop: true,
        allowSyntheticDefaultImports: true,
        forceConsistentCasingInFileNames: true,
        isolatedModules: true,
        verbatimModuleSyntax: true,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        allowJs: true,
        resolveJsonModule: true,
        declaration: false,
        declarationMap: false,
        sourceMap: true,
        incremental: true,
        removeComments: false,
        ...(hasReact ? { jsx: 'preserve' } : {}),
        ...(hasNextJs && { plugins: [{ name: 'next' }] })
      },
      include: ['**/*.ts', '**/*.d.ts', '**/*.tsx', ...(hasNextJs ? ['.next/types/**/*.ts'] : [])],
      exclude: ['node_modules', 'dist', 'build']
    };
    await writeJson(join(absoluteProjectPath, 'tsconfig.json'), tsConfig, { spaces: 2 });
  }
};

export const addDefaultTsConfigIfNeeded = async ({
  absoluteProjectPath,
  metadata
}: {
  absoluteProjectPath: string;
  metadata: Pick<
    StarterProjectMetadata,
    'hasNextJs' | 'hasOwnTsConfig' | 'hasReact' | 'hasTypescript' | 'isWebsite' | 'projectType' | 'tags'
  >;
}) => {
  const hasTsConfig = await pathExists(join(absoluteProjectPath, 'tsconfig.json'));
  if (metadata.projectType === 'es' && !hasTsConfig && !metadata.hasOwnTsConfig) {
    await addTsConfig({ absoluteProjectPath, metadata });
  }
};
