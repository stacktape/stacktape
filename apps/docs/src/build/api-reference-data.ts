import { existsSync, readFileSync } from 'node:fs';
import type { RenderedTab } from '../components/Mdx/DocsCodeBlock.tsx';
import { highlightCode, prepareCode } from './highlight-code.ts';
import { CLI_API_REFERENCE_DATA, CLI_COMMAND_REFERENCE_DATA, generatorHint } from './cli-generated-inputs.ts';

/**
 * Just the slice of Vite's plugin surface this file uses. Declared structurally so the app needs no
 * direct `vite` dependency, which would pin a second Vite version into the workspace alongside the
 * one Astro brings.
 */
type VirtualModulePlugin = {
  name: string;
  enforce: 'pre';
  resolveId: (id: string) => string | undefined;
  load: (this: { addWatchFile: (id: string) => void }, id: string) => Promise<string | undefined>;
};

const API_REFERENCE_DATA_MODULE = 'virtual:stacktape/api-reference-data';
const COMMAND_REFERENCE_DATA_MODULE = 'virtual:stacktape/cli-command-reference';
const RESOLVED_ID = `\0${API_REFERENCE_DATA_MODULE}`;
const COMMAND_RESOLVED_ID = `\0${COMMAND_REFERENCE_DATA_MODULE}`;

/**
 * Expose the CLI's generated resource and command references as data modules.
 *
 * This is a reader, not a generator: `apps/cli`'s generation pipeline owns the schema normalization
 * and emits the finished data, so the site cannot drift from the corpus the CLI ships. The file is
 * read with `readFileSync` rather than `createRequire` because Node's module cache would keep
 * serving the first parse, and `astro dev` would then ignore a regenerated artifact despite the
 * watch registration below.
 */
export const apiReferenceDataPlugin = (): VirtualModulePlugin => ({
  name: 'stacktape-api-reference-data',
  enforce: 'pre',
  resolveId(id) {
    if (id === API_REFERENCE_DATA_MODULE) return RESOLVED_ID;
    if (id === COMMAND_REFERENCE_DATA_MODULE) return COMMAND_RESOLVED_ID;
    return undefined;
  },
  async load(id) {
    if (id !== RESOLVED_ID && id !== COMMAND_RESOLVED_ID) return undefined;
    const artifact = id === RESOLVED_ID ? CLI_API_REFERENCE_DATA : CLI_COMMAND_REFERENCE_DATA;

    if (!existsSync(artifact)) {
      throw new Error(`The API reference needs ${artifact}, which does not exist. ${generatorHint('generate')}`);
    }

    this.addWatchFile(artifact);
    // Re-serialized rather than inlined verbatim so a malformed artifact fails here, at build time,
    // instead of producing a module that throws in the browser.
    const json = readFileSync(artifact, 'utf8');
    if (id === RESOLVED_ID) return renderApiReference(json);
    const data: unknown = JSON.parse(json);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`Invalid CLI command reference in ${artifact}. ${generatorHint('generate')}`);
    }
    for (const [command, reference] of Object.entries(data)) {
      const metadata = reference as Record<string, unknown>;
      const args = metadata?.args;
      if (
        typeof metadata?.publicName !== 'string' ||
        !Array.isArray(metadata?.positionals) ||
        !Array.isArray(args) ||
        args.some((value: unknown) => {
          if (!value || typeof value !== 'object') return true;
          const arg = value as Record<string, unknown>;
          return (
            typeof arg.name !== 'string' ||
            typeof arg.flag !== 'string' ||
            (arg.positional !== undefined && typeof arg.positional !== 'number') ||
            typeof arg.required !== 'boolean' ||
            !Array.isArray(arg.allowedTypes) ||
            arg.allowedTypes.some((allowedType: unknown) => typeof allowedType !== 'string') ||
            (arg.description !== undefined && typeof arg.description !== 'string') ||
            (arg.alias !== undefined && typeof arg.alias !== 'string') ||
            (arg.allowedValues !== undefined &&
              (!Array.isArray(arg.allowedValues) ||
                arg.allowedValues.some((allowedValue: unknown) => typeof allowedValue !== 'string')))
          );
        })
      ) {
        throw new Error(`Invalid CLI options for ${command} in ${artifact}. ${generatorHint('generate')}`);
      }
    }

    return `export const cliCommandReference = ${JSON.stringify(data)};`;
  }
});

// A property may appear in many union branches. Store its pre-highlighted tabs once in
// the reference bundle so selecting a leaf never has to download or run a highlighter.
const renderApiReference = async (json: string) => {
  const exampleIds = new Map<string, number>();
  const examples: Promise<RenderedTab[]>[] = [];
  const definitions: unknown = JSON.parse(json, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || !('examples' in value) || !Array.isArray(value.examples)) return value;
    const { examples: tabs, ...property } = value;
    const key = JSON.stringify(tabs);
    if (!exampleIds.has(key)) {
      exampleIds.set(key, examples.length);
      examples.push(
        Promise.all(
          tabs.map(async ({ lang, code }: { lang: string; code: string }) => {
            const source = prepareCode(code);
            return {
              lang,
              label: lang === 'yaml' ? 'YAML' : 'TypeScript',
              code: source.code.trim(),
              html: await highlightCode(source, lang)
            };
          })
        )
      );
    }
    return { ...property, exampleIndex: exampleIds.get(key) };
  });
  return `export const apiReferenceDefinitions = ${JSON.stringify(definitions)};
    export const apiReferenceExamples = ${JSON.stringify(await Promise.all(examples))};`;
};
