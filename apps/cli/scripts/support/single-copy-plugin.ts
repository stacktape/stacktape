import type { BunPlugin } from 'bun';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';

const CLI_ROOT = join(import.meta.dir, '..', '..');
const PACKAGES_ROOT = realpathSync(join(CLI_ROOT, '..', '..', 'packages'));

const BARE_IMPORT = /^(?:@[^/]+\/)?[^./@:][^/:]*(?:\/.*)?$/;
const getPackageName = (specifier: string) => specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');

/**
 * The file the bundler would load for `specifier` imported from `workspacePackage`. `Bun.resolveSync` follows the
 * runtime's rules, which ignore the `module` field: for a package without `exports`, such as an AWS client, they pick
 * the CommonJS build, which the bundler cannot tree-shake.
 */
const resolveForBundler = (specifier: string, name: string, workspacePackage: string) => {
  if (specifier === name) {
    const packageRoot = realpathSync(join(workspacePackage, 'node_modules', name));
    const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
    if (!manifest.exports && manifest.module) return join(packageRoot, manifest.module);
  }
  return Bun.resolveSync(specifier, workspacePackage);
};

/** The version `workspacePackage` has installed of `name`, or null when it does not depend on it. */
const readInstalledVersion = (workspacePackage: string, name: string): string | null => {
  const packageJsonPath = join(workspacePackage, 'node_modules', name, 'package.json');
  return existsSync(packageJsonPath) ? JSON.parse(readFileSync(packageJsonPath, 'utf8')).version : null;
};

/**
 * Bundles one copy of a dependency that several workspace packages install in the same version. Every workspace package
 * has its own lockfile and `node_modules`, so without this the CLI and `@stacktape/aws-read-only` each bring their own
 * copy of the same AWS clients, for example. An import from `packages/*` resolves from the CLI, or else from the first
 * package that installs the same version. A dependency in another version keeps its own copy.
 *
 * `fs-extra` must be one copy: `addCallerStacksToFileErrors` (`src/utils/file-error-stacks.ts`) can only wrap the copy
 * the CLI imports. A package that installs another version of it fails the build.
 */
export const createSingleCopyPlugin = (): BunPlugin => ({
  name: 'stacktape-single-copy',
  setup(build) {
    const candidates = [
      CLI_ROOT,
      ...readdirSync(PACKAGES_ROOT)
        .sort()
        .map((name) => join(PACKAGES_ROOT, name))
    ];
    const sharedOwners = new Map<string, string | null>();

    /** The workspace package to resolve `name` from instead of `importingPackage`, or null to leave the import alone. */
    const findSharedOwner = (importingPackage: string, name: string) => {
      const key = `${importingPackage}\0${name}`;
      const known = sharedOwners.get(key);
      if (known !== undefined) return known;
      const version = readInstalledVersion(importingPackage, name);
      if (version && name === 'fs-extra' && version !== readInstalledVersion(CLI_ROOT, name)) {
        throw new Error(
          `${importingPackage} uses fs-extra ${version}, the CLI ${readInstalledVersion(CLI_ROOT, name)}. Align the versions.`
        );
      }
      const owner = version && candidates.find((candidate) => readInstalledVersion(candidate, name) === version);
      const sharedOwner = owner && owner !== importingPackage ? owner : null;
      sharedOwners.set(key, sharedOwner);
      return sharedOwner;
    };

    build.onResolve({ filter: BARE_IMPORT }, ({ path, importer }) => {
      if (!importer.startsWith(PACKAGES_ROOT + sep) || importer.includes(`${sep}node_modules${sep}`)) return;
      const importingPackage = join(PACKAGES_ROOT, ...importer.slice(PACKAGES_ROOT.length + 1).split(sep, 1));
      const name = getPackageName(path);
      const owner = name.startsWith('@stacktape/') ? null : findSharedOwner(importingPackage, name);
      return owner ? { path: resolveForBundler(path, name, owner) } : undefined;
    });
  }
});
