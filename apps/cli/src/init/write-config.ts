/**
 * Putting the composed configuration on disk.
 *
 * **We never overwrite silently.** A configuration already in the repository is someone's work,
 * possibly hand-edited after the last run. The caller decides; this refuses by default.
 *
 * **Both formats come from the serialisers the rest of the product already uses.** `stringifyToYaml`
 * writes the YAML, and `convertYamlToTypescript` — the same function behind Console's config editor
 * and the YAML/TypeScript toggle in the docs — writes the TypeScript. An earlier version of this file
 * hand-rolled both so it could interleave `# why this resource exists` comments, which cost two
 * emitters and a hand-written YAML quoter to maintain. The provenance is still there; it lives in the
 * wizard, next to the resource, where it can link to the line it came from.
 */

import { readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { convertYamlToTypescript } from '@stacktape/config-authoring/converter';
import { stringifyToYaml } from '@utils/yaml';
import * as prettierEstree from 'prettier/plugins/estree';
import * as prettierTypescript from 'prettier/plugins/typescript';
import * as prettier from 'prettier/standalone';
import type { CompositionResult } from '@stacktape/config-inference/compose';
import { cliCommand } from './cli-command';

export type ConfigFormat = 'yaml' | 'typescript';

/** Every file name the CLI reads a configuration from. */
const CANDIDATE_FILENAMES = ['stacktape.yml', 'stacktape.yaml', 'stacktape.ts', 'stacktape.js'] as const;

/** An existing configuration in the repository, if there is one. */
export const findExistingConfig = (repositoryRoot: string): string | undefined =>
  CANDIDATE_FILENAMES.map((name) => join(repositoryRoot, name)).find((path) => existsSync(path));

/**
 * The project settings init declares: the project name the composition carries and the region the user deploys to.
 * Declared in the file, so every later command in the project needs only `--stage`.
 */
export type DeclaredSettings = { region?: string };

/** The composed configuration with the declared region next to the project name, where the CLI reads both. */
const withDeclaredSettings = (composition: CompositionResult, { region }: DeclaredSettings) => {
  if (region === undefined) return composition.config;
  const { projectName, ...rest } = composition.config;
  return { ...(projectName === undefined ? {} : { projectName }), region, ...rest };
};

export const renderYaml = (composition: CompositionResult, settings: DeclaredSettings = {}): string =>
  stringifyToYaml(withDeclaredSettings(composition, settings));

/**
 * The same configuration as TypeScript.
 *
 * Goes through YAML rather than straight from the composition because the shared converter takes
 * YAML, and routing both formats through one path is what stops them describing different
 * infrastructure. It also topologically sorts resources so a `connectTo` target is declared before
 * the thing that references it, which the hand-rolled emitter did not do.
 */
export const renderTypeScript = async (
  composition: CompositionResult,
  settings: DeclaredSettings = {}
): Promise<string> => yamlConfigToTypeScript(renderYaml(composition, settings));

/** A YAML configuration rewritten as a formatted `stacktape.ts`. */
export const yamlConfigToTypeScript = (yaml: string): Promise<string> =>
  // The standalone build with the two plugins TypeScript needs. The full `prettier` bundles every language's parser.
  prettier.format(convertYamlToTypescript(yaml), {
    parser: 'typescript',
    plugins: [prettierTypescript, prettierEstree],
    printWidth: 120,
    singleQuote: true
  });

export type WriteConfigResult = {
  /** Where the configuration was written. */
  path: string;
  /** Basename of that file, for anything that has to name it in a sentence. */
  filename: string;
  /**
   * The configuration that was already in the repository, if there was one.
   *
   * It is never modified. Its presence is why `path` is a `.generated.` file, and the caller has to
   * say so — a user who does not notice ends up deploying a file they did not know they had.
   */
  existingPath?: string;
  /** The region the file declares, when init declared one. */
  region?: string;
  /**
   * The `stacktape` dev dependency a TypeScript config needs, when init added or changed it in `package.json`.
   *
   * `stacktape.ts` imports the resource classes from `stacktape`, and the editor needs the package for its types.
   * Pinned to the CLI that wrote the file, so the classes and the CLI that loads them agree.
   */
  devDependency?: { specifier: string; previousVersion?: string; installCommand: string };
};

/** What the file says about itself to someone who finds it in the repository. */
const fileHeader = (filename: string, existingPath: string | undefined, installCommand: string | undefined): string => {
  const comment = filename.endsWith('.ts') ? '//' : '#';
  const config = existingPath === undefined ? '' : ` --config ${filename}`;
  return [
    `${comment} From stacktape init. Deploy: ${installCommand === undefined ? '' : `${installCommand} && `}${cliCommand()} deploy${config} --stage dev`,
    `${comment} Configuration docs: https://docs.stacktape.com/configuration/configuration-files`,
    '',
    ''
  ].join('\n');
};

const CANONICAL: Record<ConfigFormat, string> = { yaml: 'stacktape.yml', typescript: 'stacktape.ts' };
const ALONGSIDE: Record<ConfigFormat, string> = {
  yaml: 'stacktape.generated.yml',
  typescript: 'stacktape.generated.ts'
};

/**
 * Write the configuration, without ever touching one that is already there.
 *
 * There is no overwrite option, and that is the whole design. A configuration in a repository is
 * someone's work — possibly hand-edited, possibly deployed — and no amount of confirmation makes
 * replacing it from a browser tab a good default. So a second configuration lands beside the first
 * under a name that says what it is, and the person decides what to do with it.
 *
 * A previous `.generated.` file *is* replaced: that one is ours, and leaving a trail of numbered
 * copies would be a worse answer than refreshing the one we wrote last time.
 */
export const writeComposedConfig = async ({
  repositoryRoot,
  composition,
  format = 'yaml',
  stacktapeVersion,
  region,
  contents: editedContents,
  replaces
}: {
  repositoryRoot: string;
  composition: CompositionResult;
  format?: ConfigFormat;
  /** Region to declare in the file. */
  region?: string;
  /** The file as the user edited it by hand, in `format`. Written exactly as given, instead of rendering the composition. */
  contents?: string;
  /**
   * A file this same init run wrote before. It is replaced rather than treated as the user's own configuration, so
   * saving again after a change does not land a `stacktape.generated.*` beside the wizard's own earlier file.
   */
  replaces?: string;
  /** The running CLI's version. A TypeScript config in a project with a `package.json` depends on it. */
  stacktapeVersion?: string;
}): Promise<WriteConfigResult> => {
  const existing = CANDIDATE_FILENAMES.map((name) => join(repositoryRoot, name)).find(
    (candidate) => candidate !== replaces && existsSync(candidate)
  );
  const filename = existing === undefined ? CANONICAL[format] : ALONGSIDE[format];
  const path = join(repositoryRoot, filename);

  const contents =
    editedContents !== undefined
      ? editedContents
      : format === 'typescript'
        ? await renderTypeScript(composition, { region })
        : renderYaml(composition, { region });
  // A file edited by hand is written as it is.
  // Someone who finds a TypeScript file in the repository may not have the `stacktape` package it imports yet.
  const install =
    format === 'typescript' && stacktapeVersion !== undefined && existsSync(join(repositoryRoot, 'package.json'))
      ? installCommand(repositoryRoot)
      : undefined;
  await writeFile(
    path,
    editedContents === undefined ? `${fileHeader(filename, existing, install)}${contents}` : contents,
    'utf8'
  );
  // Switching between YAML and TypeScript leaves exactly one file of ours behind.
  if (replaces !== undefined && replaces !== path) await rm(replaces, { force: true });
  const devDependency =
    format === 'typescript' && stacktapeVersion !== undefined
      ? await pinStacktapeDevDependency({ repositoryRoot, version: stacktapeVersion })
      : undefined;
  return {
    path,
    filename,
    ...(existing === undefined ? {} : { existingPath: existing }),
    ...(region === undefined ? {} : { region }),
    ...(devDependency === undefined ? {} : { devDependency })
  };
};

const INSTALL_COMMANDS: ReadonlyArray<{ lockfile: string; command: string }> = [
  { lockfile: 'pnpm-lock.yaml', command: 'pnpm install' },
  { lockfile: 'yarn.lock', command: 'yarn install' },
  { lockfile: 'bun.lock', command: 'bun install' },
  { lockfile: 'bun.lockb', command: 'bun install' }
];

const installCommand = (repositoryRoot: string): string =>
  INSTALL_COMMANDS.find(({ lockfile }) => existsSync(join(repositoryRoot, lockfile)))?.command ?? 'npm install';

/**
 * Add `stacktape@<version>` to the project's dev dependencies, or move an older pin to it.
 *
 * Only for a JavaScript or TypeScript project, one with a `package.json`. Elsewhere the CLI serves the import from
 * its own authoring runtime, and adding a Node manifest to a Go or Python repository would be clutter. Nothing is
 * installed here: init never runs the project's package manager, so the user is told the command instead.
 */
const pinStacktapeDevDependency = async ({
  repositoryRoot,
  version
}: {
  repositoryRoot: string;
  version: string;
}): Promise<WriteConfigResult['devDependency']> => {
  const manifestPath = join(repositoryRoot, 'package.json');
  if (!existsSync(manifestPath)) return undefined;
  const raw = await readFile(manifestPath, 'utf8');
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // A manifest init cannot parse is not one it should rewrite.
    return undefined;
  }
  const section = (name: 'dependencies' | 'devDependencies') =>
    typeof manifest[name] === 'object' && manifest[name] !== null
      ? (manifest[name] as Record<string, string>)
      : undefined;
  const declared = section('dependencies')?.stacktape ?? section('devDependencies')?.stacktape;
  if (declared === version) return undefined;
  if (section('dependencies')?.stacktape !== undefined) {
    section('dependencies')!.stacktape = version;
  } else {
    manifest.devDependencies = { ...section('devDependencies'), stacktape: version };
  }
  const indentation = /^([ \t]+)"/m.exec(raw)?.[1] ?? '  ';
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, indentation)}\n`, 'utf8');
  return {
    specifier: `stacktape@${version}`,
    ...(declared === undefined ? {} : { previousVersion: declared }),
    installCommand: installCommand(repositoryRoot)
  };
};
