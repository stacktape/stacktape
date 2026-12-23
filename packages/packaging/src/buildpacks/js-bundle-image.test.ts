/*
 * What the production `js-bundle` image buildpack installs beside the runtime, through the real bundle and Dockerfile
 * generation. Docker is replaced by a fake that keeps the generated Dockerfile.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { BuildDockerImage, PackagingActivity } from '../runtime-contracts';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { buildJsBundleImage } from './js-bundle-image';
import { createNoopActivity } from '../../scripts/e2e-helpers';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.map((directory) => rm(directory, { force: true, recursive: true })));
  temporaryDirectories.length = 0;
});

const activity: PackagingActivity = createNoopActivity();

const writeJson = async (path: string, value: unknown) => {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify(value));
};

/**
 * A project whose handler imports `db`, an installed package (from a private registry, say) that stays out of the
 * bundle. `db` depends on `dbDependency`, installed beside it as npm hoists it. A workspace package is not used: the
 * bundler bundles those, and sees their imports.
 */
const createProject = async (
  dbDependency: { name: string; version: string },
  { asOptionalPeer = false }: { asOptionalPeer?: boolean } = {}
) => {
  const root = await mkdtemp(join(tmpdir(), 'stacktape-js-bundle-image-'));
  temporaryDirectories.push(root);
  await writeJson(join(root, 'package.json'), {
    name: 'app',
    private: true,
    dependencies: { db: '1.0.0', ...(asOptionalPeer && { [dbDependency.name]: dbDependency.version }) }
  });
  const installPackage = async (name: string, version: string, source: string, fields = {}) => {
    const directory = join(root, 'node_modules', ...name.split('/'));
    await writeJson(join(directory, 'package.json'), { name, version, main: 'index.js', ...fields });
    await writeFile(join(directory, 'index.js'), source);
  };
  await installPackage(
    'db',
    '1.0.0',
    `module.exports = { client: () => require(${JSON.stringify(dbDependency.name)}) };\n`,
    asOptionalPeer
      ? {
          peerDependencies: { [dbDependency.name]: dbDependency.version },
          peerDependenciesMeta: { [dbDependency.name]: { optional: true } }
        }
      : { dependencies: { [dbDependency.name]: dbDependency.version } }
  );
  await installPackage(dbDependency.name, dbDependency.version, 'module.exports = {};\n');
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'index.ts'), "import { client } from 'db';\nconsole.log(client());\n");
  return root;
};

/** Builds the image of `root` and returns the Dockerfile and the files of the build context Docker was given. */
const buildImage = async (
  root: string,
  {
    includeFiles,
    imageExtension,
    existingDigests = [],
    registryCaches
  }: {
    includeFiles?: string[];
    imageExtension?: Parameters<typeof buildJsBundleImage>[0]['imageExtension'];
    existingDigests?: string[];
    /** The caches a CI build is offered. */
    registryCaches?: Pick<Parameters<typeof buildJsBundleImage>[0], 'imageCache' | 'cacheFromRef' | 'cacheToRef'>;
  } = {}
) => {
  let build: { dockerfile: string; context: string[]; cache: Record<string, unknown> } | undefined;
  const buildDockerImage: BuildDockerImage = async ({ buildContextPath, dockerfilePath, ...options }) => {
    build = {
      cache: { imageCache: options.imageCache, cacheFromRef: options.cacheFromRef, cacheToRef: options.cacheToRef },
      dockerfile: await readFile(join(buildContextPath, dockerfilePath ?? 'Dockerfile'), 'utf8'),
      context: (await readdir(buildContextPath, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile() && !entry.name.includes('Dockerfile'))
        .map((entry) => relative(buildContextPath, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
        .sort()
    };
    return { id: 'sha256:fake', size: 1, dockerOutput: '', duration: 0, created: Date.now() };
  };
  await buildJsBundleImage({
    name: 'api',
    cwd: root,
    entryfilePath: join(root, 'src', 'index.ts'),
    distFolderPath: join(root, '.stacktape', 'dist'),
    existingDigests,
    ...(imageExtension && { imageExtension }),
    ...registryCaches,
    invocationId: 'test',
    activity,
    minify: false,
    nodeTarget: '24',
    nodeVersion: 24,
    requiresGlibcBinaries: false,
    dependenciesToExcludeFromBundle: ['db'],
    nativeDependencyInstallationRootPath: join(root, '.stacktape', 'native'),
    installDependencies: async () => {},
    runDocker: async () => {
      throw new Error('Docker should not run for this bundle.');
    },
    buildDockerImage,
    checkDockerImageExists: async () => false,
    getDockerImageDetails: async () => {
      throw new Error('Not used outside dev mode.');
    },
    createPackagingError: ({ message, cause }) => new Error(message, cause === undefined ? undefined : { cause }),
    runtimeTools: { tini: false, curl: false },
    ...(includeFiles && { includeFiles })
  });
  if (build === undefined) throw new Error('The buildpack did not build an image.');
  return build;
};

/** Builds the image of `root` and returns the stage of the Dockerfile that the image runs. */
const buildRuntimeStage = async (...input: Parameters<typeof buildImage>) => {
  const { dockerfile } = await buildImage(...input);
  return dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
};

const copiesOf = (dockerfile: string) => dockerfile.match(/^COPY .+$/gm);

describe('js-bundle image runtime tools', () => {
  test('an Alpine image gets openssl when a package installed beside the bundle depends on Prisma', async () => {
    const root = await createProject({ name: '@prisma/client', version: '5.22.0' });

    expect(await buildRuntimeStage(root)).toContain('apk add --no-cache openssl');
  });

  test('an Alpine image gets openssl when the production install gives an installed package Prisma as an optional peer', async () => {
    // The function includes the project's manifest, so the image installs Prisma from it, and `db` loads it.
    const root = await createProject({ name: '@prisma/client', version: '5.22.0' }, { asOptionalPeer: true });

    expect(await buildRuntimeStage(root, { includeFiles: ['package.json'] })).toContain('apk add --no-cache openssl');
  });

  test('an Alpine image installs nothing beside the runtime when no installed package uses Prisma', async () => {
    const root = await createProject({ name: 'ms', version: '2.1.3' });

    expect(await buildRuntimeStage(root)).not.toContain('apk add');
  });
});

describe('js-bundle image layers', () => {
  test('the install reads only its inputs, and files that are not code get their own layer', async () => {
    const root = await createProject({ name: 'ms', version: '2.1.3' });
    await writeFile(join(root, 'schema.prisma'), 'generator client {}\n');
    await mkdir(join(root, 'data'));
    await writeFile(join(root, 'data', 'words.txt'), 'included\n');

    const { dockerfile, context } = await buildImage(root, { includeFiles: ['schema.prisma', 'data/**'] });

    expect(copiesOf(dockerfile)).toEqual([
      'COPY install/ /install-dir/',
      'COPY --from=deps /install-dir/ /app',
      'COPY assets/ /app/',
      'COPY code/ /app/'
    ]);
    expect(context).toEqual(['assets/data/words.txt', 'code/index.js', 'code/index.js.map', 'install/schema.prisma']);
  });

  test('the install keeps running beside the whole bundle when the bundle has a lockfile', async () => {
    const root = await createProject({ name: 'ms', version: '2.1.3' });
    await writeJson(join(root, 'package-lock.json'), { name: 'app', lockfileVersion: 3, packages: {} });

    const { dockerfile, context } = await buildImage(root, { includeFiles: ['package-lock.json'] });

    expect(copiesOf(dockerfile)).toEqual(['COPY . /install-dir/', 'COPY --from=deps /install-dir/ /app']);
    expect(context).toEqual(['index.js', 'index.js.map', 'package-lock.json']);
  });
});

test('a CI build starts from the previous image when it installs something, and from no cache when it does not', async () => {
  const imageCache = { previousImage: 'registry/repository:api--digest--v000001' };
  const registryCaches = {
    imageCache,
    cacheFromRef: 'registry/repository:api-cache',
    cacheToRef: 'registry/repository:api-cache'
  };
  const installing = await createProject({ name: 'ms', version: '2.1.3' });
  const bundled = await createProject({ name: 'ms', version: '2.1.3' });
  await writeFile(join(bundled, 'src', 'index.ts'), 'console.log(1);\n');

  expect((await buildImage(installing, { registryCaches })).cache).toEqual({ imageCache });
  expect((await buildImage(bundled, { registryCaches })).cache).toEqual({});
});

test('returning to cached image source still rebuilds against the current overlay identity', async () => {
  const root = await createProject({ name: 'ms', version: '2.1.3' });
  const sourcePath = join(root, 'src', 'index.ts');
  const original = await readFile(sourcePath, 'utf8');
  const built: string[] = [];
  let current: string[] = [];
  const build = async () => {
    await buildRuntimeStage(root, {
      existingDigests: [...built],
      imageExtension: {
        digestInput: { supervisor: 'pinned' },
        existingDigests: current,
        transform: async ({ dockerfileContents, packagingDigest }) => {
          built.push(packagingDigest);
          return dockerfileContents;
        }
      }
    });
    current = [built.at(-1)!];
  };
  await build();
  await writeFile(sourcePath, original + '\nconsole.log("new code");\n');
  await build();
  await writeFile(sourcePath, original);
  await build();
  expect(built).toHaveLength(3);
  expect(built[0]).not.toBe(built[1]);
  expect(built[2]).toBe(built[0]);
});
