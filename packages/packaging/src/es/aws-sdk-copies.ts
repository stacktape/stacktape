/**
 * Whether a Lambda function's build may bundle the project's own AWS SDK when nobody asked for it.
 *
 * A bundled SDK starts faster than the copy in the Lambda runtime, but a function must never run code of both: a
 * client of one version fails with a `lib-*` helper or a Smithy package of another. The bundler can only vouch for what
 * it sees, so the default is the runtime's copy unless the finished build proves that all SDK code is inside it, in one
 * version, and that the project chose that version. `bundleAwsSdk` skips all of this either way.
 */
import type { BuildMetafile } from '../split-bundler/types';
import { readFile, realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { transformToUnixPath } from '../fs/files';
import { resolveBunOutputPath } from './artifact-identity';
import { getModuleName, isNodeBuiltinImport, isRuntimeProvidedLambdaModule } from './import-classification';
import { findInstalledPackage, readPackageManifest, type PackageManifest } from './installed-packages';

/** The packages an SDK client consists of. Two copies of one of them do not work together. */
const SDK_PACKAGE = /^@(?:aws-sdk|smithy|aws)\//;

/** OpenTelemetry's SDK plugin patches a client while it is loaded from a file, and silently records nothing otherwise. */
const SDK_LOAD_HOOK = '@opentelemetry/instrumentation-aws-sdk';

const LITERAL = String.raw`(?:'[^'\n]*'|"[^"\n]*"|\x60[^\x60$]*\x60)`;
/** Code that can load a package whose name the bundler does not see. */
const OPAQUE_LOADS = [
  new RegExp(String.raw`\bimport\s*\(\s*(?!${LITERAL}\s*[,)])`),
  new RegExp(String.raw`\brequire\s*\(\s*(?!${LITERAL}\s*,?\s*\))`),
  // `require` handed on under another name.
  /[=(,:?&|[]\s*(?:module\s*\.\s*)?require\s*(?:[;,):?&|\]}]|$)/m,
  /\bmodule\s*\.\s*require\b/,
  /\bcreateRequire\b/,
  /\beval\s*\(/
];

const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

/** Whether the default may try a build with the SDK bundled. `isBundledAwsSdkSafe` then judges the result. */
export const mayBundleAwsSdk = ({
  bundleAwsSdk,
  isLambda,
  nodeTarget,
  packagesOutsideBundle
}: {
  bundleAwsSdk: boolean | undefined;
  isLambda: boolean | undefined;
  nodeTarget: number | string | undefined;
  /** Packages the configuration keeps out of the bundle: their copy, and what it loads, can come from anywhere. */
  packagesOutsideBundle: readonly string[];
}) =>
  bundleAwsSdk === undefined &&
  packagesOutsideBundle.length === 0 &&
  isRuntimeProvidedLambdaModule({ isLambda, moduleName: '@aws-sdk/client-s3', nodeTarget });

/** The installed package a file belongs to, by its directory in `node_modules`. */
const getInstalledPackage = (file: string) => {
  const marker = '/node_modules/';
  const index = file.lastIndexOf(marker);
  if (index === -1) return undefined;
  const name = getModuleName(file.slice(index + marker.length));
  return { name, directory: `${file.slice(0, index + marker.length)}${name}` };
};

/** The range `manifest` asks for `name` in. */
const getDeclaredRange = (manifest: PackageManifest & { devDependencies?: Record<string, string> }, name: string) =>
  manifest.dependencies?.[name] ??
  manifest.optionalDependencies?.[name] ??
  manifest.peerDependencies?.[name] ??
  manifest.devDependencies?.[name];

/** Whether a `package.json` between a file of the project and the project's root lists the package. */
const isDeclaredByProject = async ({
  file,
  name,
  projectRoot
}: {
  file: string;
  name: string;
  projectRoot: string;
}): Promise<boolean> => {
  const directories: string[] = [];
  for (let directory = await realpath(dirname(file)); ; directory = dirname(directory)) {
    directories.push(directory);
    if (directory === projectRoot || dirname(directory) === directory) break;
  }
  if (directories.at(-1) !== projectRoot) return false;
  const manifests = await Promise.all(directories.map((path) => readPackageManifest(path).catch(() => undefined)));
  return manifests.some((manifest) => manifest && getDeclaredRange(manifest, name) !== undefined);
};

/** Whether an installed package lists another one in a range its installed version fits. */
const isDeclaredByPackage = async (importer: string, name: string, directory: string): Promise<boolean> => {
  const [manifest, { version }] = await Promise.all([readPackageManifest(importer), readPackageManifest(directory)]);
  const range = getDeclaredRange({ ...manifest, devDependencies: {} }, name);
  return range !== undefined && version !== undefined && Bun.semver.satisfies(version, range);
};

/**
 * Whether a build with the SDK bundled keeps every function in it on one copy of the SDK that the project chose. A
 * build that imports no SDK is safe as well: it is the same either way.
 */
export const isBundledAwsSdkSafe = async ({
  metafile,
  projectRoot
}: {
  metafile: BuildMetafile;
  /** The top of the project (`findProjectRoot`). */
  projectRoot: string;
}): Promise<boolean> => {
  const root = await realpath(projectRoot);
  const resolveInput = (path: string) => transformToUnixPath(resolveBunOutputPath(process.cwd(), path));
  const imports = Object.entries(metafile.inputs).flatMap(([path, input]) => {
    const importer = resolveInput(path);
    const importerPackage = getInstalledPackage(importer);
    return input.imports.map(({ path: target, original, external }) => {
      const targetPackage = external ? undefined : getInstalledPackage(resolveInput(target));
      return {
        importer,
        importerPackage,
        isExternal: external === true,
        name: targetPackage?.name ?? getModuleName(original ?? target),
        directory: targetPackage?.directory,
        isBuiltin: isNodeBuiltinImport(original ?? target)
      };
    });
  });
  const isSdkFamily = (moduleName: string) =>
    isRuntimeProvidedLambdaModule({ isLambda: true, moduleName, nodeTarget: 24 });
  if (!imports.some(({ name }) => isSdkFamily(name))) return true;
  if (imports.some(({ name }) => name === SDK_LOAD_HOOK)) return false;

  const copies = new Map<string, string>();
  for (const { name, directory, isExternal, isBuiltin } of imports) {
    if (isBuiltin || !SDK_PACKAGE.test(name)) continue;
    // Left out, or found outside `node_modules`, as in the cache Bun installs missing packages into.
    if (isExternal || !directory) return false;
    if ((copies.get(name) ?? directory) !== directory) return false;
    copies.set(name, directory);
  }

  const edges = new Map(
    imports
      .filter(({ importerPackage, directory }) => !directory || importerPackage?.directory !== directory)
      .map((edge) => [`${edge.importerPackage?.directory ?? edge.importer}\0${edge.name}\0${edge.isExternal}`, edge])
  );
  const areEdgesSafe = await Promise.all(
    [...edges.values()].map(async ({ importer, importerPackage, name, directory, isExternal, isBuiltin }) => {
      if (isBuiltin) return true;
      // An installed package outside the bundle can load an SDK of its own. One nobody installed loads nothing.
      if (isExternal) return !(await findInstalledPackage({ name, fromDirectory: dirname(importer) }));
      if (!directory || !SDK_PACKAGE.test(name)) return true;
      if (importerPackage) return isDeclaredByPackage(importerPackage.directory, name, directory);
      return !isSdkFamily(name) || isDeclaredByProject({ file: importer, name, projectRoot: root });
    })
  );
  if (areEdgesSafe.includes(false)) return false;

  const areLoadsVisible = await Promise.all(
    Object.keys(metafile.inputs)
      .filter((path) => /\.[cm]?[jt]sx?$/.test(path))
      .map(async (path) => {
        const source = await readFile(resolveInput(path), 'utf8');
        if (!OPAQUE_LOADS.some((load) => load.test(source))) return true;
        const code = withoutComments(source);
        return !OPAQUE_LOADS.some((load) => load.test(code));
      })
  );
  return !areLoadsVisible.includes(false);
};
