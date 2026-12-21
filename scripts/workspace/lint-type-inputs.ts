// Type-aware lint rules read types the way `bun check` does, and some of those types come from ignored, generated
// files: the built @stacktape/ui-react declarations, the Stacktape declarations for Monaco, the Console's Prisma client
// and config schema types, and the content-collection types of the Astro sites. Without them some types are
// unresolved and the results differ from CI, which lints after `turbo run typecheck` has created them.
//
// `pnpm lint` and the pre-commit hook create what is missing before they lint; `node
// scripts/workspace/lint-type-inputs.ts` does only that. It returns at once when everything is there.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const consoleIsMounted = (repositoryRoot = root) =>
  ['api', 'ui'].every((part) => existsSync(path.join(repositoryRoot, 'apps', 'console', part, 'package.json')));

const astroSites = ['apps/docs', 'apps/website'];
const astroTypes = (site: string) => `${site}/.astro/types.d.ts`;

export const typeInputs = (repositoryRoot = root, withConsole = consoleIsMounted(repositoryRoot)) => [
  'packages/ui-react/dist',
  'apps/cli/.generated/monaco-declarations',
  ...(withConsole ? ['apps/console/api/@generated/prisma', 'apps/console/ui/src/generated'] : []),
  ...astroSites.map(astroTypes)
];

export const missingTypeInputs = (repositoryRoot = root) =>
  typeInputs(repositoryRoot).filter((input) => !existsSync(path.join(repositoryRoot, input)));

/** The script a package runs as its command, started with Node itself, so no shell splits paths with spaces. */
const binOf = (directory: string, packageName: string) => {
  const manifest = createRequire(path.join(directory, 'package.json')).resolve(`${packageName}/package.json`);
  const { bin }: { bin: string | Record<string, string> } = JSON.parse(readFileSync(manifest, 'utf8'));
  const script = typeof bin === 'string' ? bin : bin[packageName];
  if (!script) throw new Error(`${packageName} has no command named ${packageName}.`);
  return path.join(path.dirname(manifest), script);
};

const runNode = (script: string, args: string[], cwd: string) =>
  spawnSync(process.execPath, [script, ...args], { cwd, stdio: ['ignore', 'inherit', 'inherit'] });

/** Creates the missing type inputs. False, after saying what is missing, when some could not be created. */
export const ensureTypeInputs = () => {
  const missing = missingTypeInputs();
  if (missing.length === 0) return true;
  process.stderr.write(`Creating the generated files that lint types need: ${missing.join(', ')}.\n`);
  if (missing.some((input) => !input.endsWith('/.astro/types.d.ts')))
    runNode(binOf(root, 'turbo'), ['run', 'typecheck', '--output-logs=errors-only'], root);
  // The Astro sites' typecheck tasks keep no outputs, so a Turbo cache hit does not bring their types back. `astro
  // sync` writes only those types, much faster than the type check that also writes them.
  for (const site of astroSites)
    if (!existsSync(path.join(root, astroTypes(site))))
      runNode(binOf(path.join(root, site), 'astro'), ['sync'], path.join(root, site));
  const stillMissing = missingTypeInputs();
  if (stillMissing.length === 0) return true;
  process.stderr.write(`Could not create ${stillMissing.join(', ')}. Run pnpm typecheck and fix what it reports.\n`);
  return false;
};

if (process.argv[1] === fileURLToPath(import.meta.url) && !ensureTypeInputs()) process.exitCode = 1;
