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
    runtime = 'node',
    outputModuleFormat,
    existingDigests = []
  }: {
    includeFiles?: string[];
    outputModuleFormat?: 'esm';
    runtime?: Parameters<typeof buildJsBundleImage>[0]['runtime'];
    imageExtension?: Parameters<typeof buildJsBundleImage>[0]['imageExtension'];
    existingDigests?: string[];
  } = {}
) => {
  let build: { dockerfile: string; context: string[] } | undefined;
  const buildDockerImage: BuildDockerImage = async ({ buildContextPath, dockerfilePath }) => {
    build = {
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
    runtime,
    ...(outputModuleFormat && { outputModuleFormat }),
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

const writeIncludedFiles = async (root: string) => {
  await writeFile(join(root, 'schema.prisma'), 'generator client {}\n');
  await writeFile(join(root, '.toolrc.cjs'), 'module.exports = {};\n');
  await mkdir(join(root, 'data'));
  await writeFile(join(root, 'data', 'words.txt'), 'included\n');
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
    await writeIncludedFiles(root);

    const { dockerfile, context } = await buildImage(root, { includeFiles: ['data/**', '.toolrc.cjs'] });

    expect(copiesOf(dockerfile)).toEqual([
      'COPY --from=deps /install-dir/ /app',
      'COPY assets/ /app/',
      'COPY code/ /app/'
    ]);
    expect(context).toEqual(['assets/data/words.txt', 'code/.toolrc.cjs', 'code/index.js', 'code/index.js.map']);
  });

  // Docker reads `.dockerignore` only at the root of the context, and its patterns name paths from there.
  test.each<[string, { includeFiles: string[]; type?: 'module' }]>([
    ['named in includeFiles', { includeFiles: ['.dockerignore', 'data/**'] }],
    ['matched by a broad pattern', { includeFiles: ['{.*,data/**}'] }],
    ['in an ESM bundle', { includeFiles: ['.dockerignore', 'data/**'], type: 'module' }]
  ])('a .dockerignore %s stays at the root of the context, beside the whole bundle', async (_name, input) => {
    const root = await createProject({ name: 'ms', version: '2.1.3' });
    await writeIncludedFiles(root);
    await writeFile(join(root, '.dockerignore'), 'data/private.txt\n');
    await writeFile(join(root, 'data', 'private.txt'), 'private\n');

    const { dockerfile, context } = await buildImage(root, {
      includeFiles: input.includeFiles,
      ...(input.type === 'module' && { outputModuleFormat: 'esm' })
    });

    expect(copiesOf(dockerfile)?.filter((copy) => !copy.includes('package.json'))).toEqual([
      'COPY --from=deps /install-dir/ /app',
      'COPY . /app/'
    ]);
    expect(context).toContain('.dockerignore');
    expect(context).toContain('data/private.txt');
    expect(context).toContain('index.js');
  });

  test('a project may include a folder of any name, and the staged layers are gone after the build', async () => {
    const root = await createProject({ name: 'ms', version: '2.1.3' });
    await mkdir(join(root, '.image-layers'));
    await writeFile(join(root, '.image-layers', 'included.txt'), 'included\n');

    for (const _build of ['first', 'into the same output directory']) {
      const { context } = await buildImage(root, { includeFiles: ['.image-layers/**'] });
      expect(context).toEqual(['assets/.image-layers/included.txt', 'code/index.js', 'code/index.js.map']);
    }
    expect(await readdir(join(root, '.stacktape'))).toEqual(['dist']);
  });

  // An install script can read an included file, such as Puppeteer's `.puppeteerrc.cjs`.
  test.each<[string, { prismaSchema?: boolean; yarn?: boolean; runtime?: 'node' | 'bun' }]>([
    ['a Prisma schema', { prismaSchema: true }],
    ['Yarn', { yarn: true }],
    ['the Bun runtime', { runtime: 'bun' }]
  ])(
    'with %s, the install runs beside the included files, without the code',
    async (_name, { prismaSchema = false, yarn = false, runtime }) => {
      const root = await createProject({ name: 'ms', version: '2.1.3' });
      await writeIncludedFiles(root);
      if (yarn) await writeFile(join(root, 'yarn.lock'), '# yarn lockfile v1\n');

      const { dockerfile, context } = await buildImage(root, {
        includeFiles: ['data/**', '.toolrc.cjs', ...(prismaSchema ? ['schema.prisma'] : [])],
        runtime
      });

      // The assets are only the empty directory the bundler leaves for the entry file.
      expect(copiesOf(dockerfile)).toEqual([
        'COPY install/ /install-dir/',
        'COPY --from=deps /install-dir/ /app',
        'COPY assets/ /app/',
        'COPY code/ /app/'
      ]);
      expect(context).toEqual([
        'code/index.js',
        'code/index.js.map',
        'install/.toolrc.cjs',
        'install/data/words.txt',
        ...(prismaSchema ? ['install/schema.prisma'] : [])
      ]);
    }
  );

  test('a Yarn project with code swap installs beside the whole bundle', async () => {
    const root = await createProject({ name: 'ms', version: '2.1.3' });
    await writeFile(join(root, 'yarn.lock'), '# yarn lockfile v1\n');

    const { dockerfile } = await buildImage(root, {
      imageExtension: {
        digestInput: {},
        existingDigests: [],
        transform: async ({ dockerfileContents, nodeBaseDigest }) => {
          expect(nodeBaseDigest).toBeUndefined();
          return dockerfileContents;
        }
      }
    });

    expect(copiesOf(dockerfile)).toEqual(['COPY . /install-dir/', 'COPY --from=deps /install-dir/ /app']);
  });

  test('the install keeps running beside the whole bundle when the bundle has a lockfile', async () => {
    const root = await createProject({ name: 'ms', version: '2.1.3' });
    await writeJson(join(root, 'package-lock.json'), { name: 'app', lockfileVersion: 3, packages: {} });

    const { dockerfile, context } = await buildImage(root, { includeFiles: ['package-lock.json'] });

    expect(copiesOf(dockerfile)).toEqual(['COPY . /install-dir/', 'COPY --from=deps /install-dir/ /app']);
    expect(context).toEqual(['index.js', 'index.js.map', 'package-lock.json']);
  });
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
