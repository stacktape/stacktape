/* eslint-disable no-await-in-loop -- Build modes and runtime dependency transitions reuse output directories sequentially. */
/*
 * The two ES bundlers must classify a bare import the same way.
 *
 * They answer the same question — bundle this, leave it to the runtime, or externalize and install
 * it — and they used to answer it from two hand-maintained copies of the same rules. The copies
 * drifted: the split bundler never learned that a Lambda runtime already ships the AWS SDK, and it
 * failed a whole build on package metadata the per-Lambda bundler tolerates.
 *
 * These tests pin the shared behaviour at the level a customer feels it: what ends up in the
 * artifact.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { afterEach, describe, expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { buildEsCode } from '../bundlers/es';
import { buildSplitBundle } from './bundler';
import type { PackagingErrorDetails } from './types';

const temporaryDirectories: string[] = [];
const createPackagingError = ({ message, cause }: PackagingErrorDetails) =>
  new Error(message, cause === undefined ? undefined : { cause });

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const createRoot = async () => {
  const root = await mkdtemp(join(tmpdir(), 'stacktape-split-parity-'));
  temporaryDirectories.push(root);
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'parity-fixture', private: true }));
  return root;
};

/** A stand-in package, so the fixtures never need a real install. */
const writePackage = async ({
  root,
  name,
  files = {},
  packageJson = {}
}: {
  root: string;
  name: string;
  files?: Record<string, string>;
  packageJson?: Record<string, unknown>;
}) => {
  const packageRoot = join(root, 'node_modules', name);
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    join(packageRoot, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'index.js', ...packageJson })
  );
  await Promise.all([
    writeFile(
      join(packageRoot, 'index.js'),
      files['index.js'] ?? `module.exports = { name: ${JSON.stringify(name)} };`
    ),
    ...Object.entries(files)
      .filter(([file]) => file !== 'index.js')
      .map(([file, contents]) => writeFile(join(packageRoot, file), contents))
  ]);
  return packageRoot;
};

const splitBundle = async ({
  root,
  entries,
  ...options
}: {
  root: string;
  entries: string[];
  tsConfigPath?: string;
  sourceMapBannerType?: 'disabled' | 'pre-compiled';
  isLambda?: boolean;
  nodeTarget?: number | string;
  bundleAwsSdk?: boolean;
  excludeDependencies?: string[];
  dependenciesToExcludeFromBundle?: string[];
}) =>
  buildSplitBundle({
    entrypoints: entries.map((name) => ({
      name,
      jobName: name,
      entryfilePath: join(root, 'src', `${name}.ts`),
      distFolderPath: join(root, 'dist', name)
    })),
    sharedOutdir: join(root, 'shared'),
    cwd: root,
    minify: false,
    sourceMaps: 'disabled',
    installDependencies: async () => {},
    createPackagingError,
    ...options
  });

describe('Prisma, whose query engine no import reaches', () => {
  test('a schema the artifact cannot run with fails the build instead of the first invocation', async () => {
    const root = await createRoot();
    // Prisma 6 with the `prisma-client` generator and no engineType is unsupported. The per-Lambda path
    // has always said so at build time; the split path used to package it happily.
    await writeFile(join(root, 'schema.prisma'), 'generator client { provider = "prisma-client" }');
    await writePackage({
      root,
      name: '@prisma/client',
      packageJson: { version: '6.2.0' },
      files: { 'index.js': 'module.exports = { PrismaClient: class {} };' }
    });
    await mkdir(join(root, 'src'), { recursive: true });
    await Promise.all(
      ['api', 'worker'].map((entry) =>
        writeFile(
          join(root, 'src', `${entry}.ts`),
          `import { PrismaClient } from '@prisma/client';\nexport const handler = async () => new PrismaClient();\n`
        )
      )
    );

    await expect(splitBundle({ root, entries: ['api', 'worker'], isLambda: true, nodeTarget: 24 })).rejects.toThrow(
      /engineType/i
    );
  });
});

type ClientFormat = 'generated' | 'reformatted' | 'opaque';

/**
 * The configuration `prisma generate` writes, or the same object after a transpiler such as Bun's reformatted it:
 * bare keys and the inlined schema in a template literal, where a schema comment can spell out a configuration key.
 */
const writeConfig = (version: string, engineType: string, format: ClientFormat) =>
  format === 'opaque'
    ? `const config = JSON.parse(${JSON.stringify(JSON.stringify({ clientVersion: version, engineType }))})`
    : format === 'generated'
      ? [
          'const config = {',
          `  "generator": {\n    "name": "client",\n    "config": {\n      "engineType": ${JSON.stringify(engineType)}\n    }\n  },`,
          `  "clientVersion": ${JSON.stringify(version)},`,
          '  "inlineSchema": "generator client {\\n  provider = \\"prisma-client-js\\"\\n}",',
          '  "copyEngine": true',
          '}'
        ].join('\n')
      : [
          'const config = {',
          `  generator: {\n    name: 'client',\n    config: {\n      engineType: ${JSON.stringify(engineType)},\n    },\n  },`,
          `  clientVersion: ${JSON.stringify(version)},`,
          '  inlineSchema: `generator client {',
          '  provider   = "prisma-client-js"',
          '  // was engineType: "library", copyEngine: false',
          `  engineType = ${JSON.stringify(engineType)}`,
          '}`,',
          '  copyEngine: true,',
          '};'
        ].join('\n');

describe("a Lambda's bundled Prisma client", () => {
  // The fallback each `prisma-client-js` version generates when the bundled client finds no `schema.prisma` beside
  // itself, as `prisma generate` writes it for the default output.
  const fallbacks = {
    '5.0.0': [
      "if (!fs.existsSync(path.join(__dirname, 'schema.prisma'))) {",
      '  config.dirname = path.join(process.cwd(), "node_modules/.prisma/client")',
      '  config.isBundled = true',
      '}'
    ],
    '6.19.3': [
      "if (!fs.existsSync(path.join(__dirname, 'schema.prisma'))) {",
      '  const alternativePaths = [',
      '    "node_modules/.prisma/client",',
      '    ".prisma/client",',
      '  ]',
      '  const alternativePath = alternativePaths.find((altPath) => {',
      "    return fs.existsSync(path.join(process.cwd(), altPath, 'schema.prisma'))",
      '  }) ?? alternativePaths[0]',
      '  config.dirname = path.join(process.cwd(), alternativePath)',
      '  config.isBundled = true',
      '}'
    ],
    // Not a shape Prisma generates: the build cannot tell where this client looks.
    '6.99.0': ['config.dirname = require("./locate")(__dirname)']
  };

  /**
   * A client generated into the project, as a custom `output` puts it, with its schema and optionally an engine file.
   * `engineType` is what the client's configuration records; the file can be one an earlier generation left behind.
   */
  const writeGeneratedClient = async (
    root: string,
    version: keyof typeof fallbacks,
    engineType: 'library' | 'binary' | 'client',
    engine: string | undefined,
    format: ClientFormat = 'generated'
  ) => {
    const clientDirectory = join(root, 'generated', 'client');
    await mkdir(clientDirectory, { recursive: true });
    const files: Record<string, string> = {
      'index.js': [
        "const path = require('path')",
        "const fs = require('fs')",
        writeConfig(version, engineType, format),
        'config.dirname = __dirname',
        ...fallbacks[version],
        'exports.dirname = config.dirname'
      ].join('\n'),
      'locate.js': 'module.exports = (directory) => directory;',
      'schema.prisma': 'generator client { provider = "prisma-client-js" }',
      ...(engine ? { [engine]: 'engine' } : {})
    };
    await Promise.all(
      Object.entries(files).map(([file, contents]) => writeFile(join(clientDirectory, file), contents))
    );
    await mkdir(join(root, 'src'));
    await writeFile(
      join(root, 'src/api.ts'),
      "import { dirname } from '../generated/client/index.js'; export const handler = () => dirname;"
    );
  };

  const buildLambda = (root: string) =>
    buildEsCode({
      sourcePath: join(root, 'src/api.ts'),
      distPath: join(root, 'single/index.js'),
      cwd: root,
      externals: [],
      isLambda: true,
      outputModuleFormat: 'esm',
      sourceMaps: 'disabled',
      sourceMapBannerType: 'pre-compiled',
      createPackagingError
    });

  test.each([
    ['Prisma 5.0.0', '5.0.0', 'library', 'libquery_engine-rhel-openssl-3.0.x.so.node', '.prisma/client', 'generated'],
    [
      'Prisma 6 with a binary engine',
      '6.19.3',
      'binary',
      'query-engine-rhel-openssl-3.0.x',
      '.prisma/client',
      'generated'
    ],
    // The query compiler finds its wasm under the generator output, where the build copies it.
    ['the query compiler', '6.19.3', 'client', undefined, 'node_modules/.prisma/client', 'generated'],
    // Regenerating with `engineType = "client"` leaves the library engine behind; the client never loads it.
    [
      'the query compiler beside a stale query engine',
      '6.19.3',
      'client',
      'libquery_engine-rhel-openssl-3.0.x.so.node',
      'node_modules/.prisma/client',
      'generated'
    ],
    [
      'a reformatted query compiler beside a stale query engine',
      '6.19.3',
      'client',
      'libquery_engine-rhel-openssl-3.0.x.so.node',
      'node_modules/.prisma/client',
      'reformatted'
    ],
    ['a reformatted Prisma 6 library client', '6.19.3', 'library', undefined, '.prisma/client', 'reformatted']
  ] as const)(
    'built from %s looks for its engine in /var/task',
    async (_, version, engineType, engine, expected, format: ClientFormat) => {
      const root = await createRoot();
      await writeGeneratedClient(root, version, engineType, engine, format);
      await buildLambda(root);
      await splitBundle({ root, entries: ['api'], sourceMapBannerType: 'pre-compiled' });
      for (const source of [join(root, 'single'), join(root, 'dist/api')]) {
        // The working directory stands in for `/var/task`. The client is bundled, so no schema is beside it.
        const runtime = await realpath(await mkdtemp(join(tmpdir(), 'stacktape-prisma-fallback-')));
        temporaryDirectories.push(runtime);
        await cp(source, runtime, { recursive: true });
        const execution = spawnSync(
          process.env.npm_node_execpath || 'node',
          [
            '--input-type=module',
            '--eval',
            `import { handler } from ${JSON.stringify(pathToFileURL(join(runtime, 'index.js')).href)}; console.log(JSON.stringify(handler()));`
          ],
          { cwd: runtime, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8', timeout: 10_000 }
        );
        expect(execution.status, `${basename(source)}: ${execution.stderr}`).toBe(0);
        expect(JSON.parse(execution.stdout), basename(source)).toBe(join(runtime, expected));
      }
    },
    30_000
  );

  test('with a query engine and a fallback the build cannot redirect fails the build on both paths', async () => {
    const root = await createRoot();
    await writeGeneratedClient(root, '6.99.0', 'library', 'libquery_engine-rhel-openssl-3.0.x.so.node');
    const message = /Prisma 6\.99\.0.*cannot redirect[\s\S]*engineType = "client"/;
    await expect(buildLambda(root)).rejects.toThrow(message);
    await expect(splitBundle({ root, entries: ['api'] })).rejects.toThrow(message);
  });

  // An engine file beside the client does not decide: it can be one an earlier generation left.
  test('whose engine the build cannot read fails the build on both paths', async () => {
    const root = await createRoot();
    await writeGeneratedClient(root, '6.19.3', 'client', 'libquery_engine-rhel-openssl-3.0.x.so.node', 'opaque');
    const message = /Prisma client generated in .* does not record which engine it uses/;
    await expect(buildLambda(root)).rejects.toThrow(message);
    await expect(splitBundle({ root, entries: ['api'] })).rejects.toThrow(message);
  });
});

describe('a handler the config names by export', () => {
  test('survives split bundling, so naming one need not cost the shared layer', async () => {
    const root = await createRoot();
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src', 'shared.ts'), 'export const shared = () => "shared";');
    await Promise.all(
      ['api', 'worker'].map((entry) =>
        writeFile(
          join(root, 'src', `${entry}.ts`),
          `import { shared } from './shared';\nexport const processOrder = async () => shared();\n`
        )
      )
    );

    await splitBundle({ root, entries: ['api', 'worker'], isLambda: true, nodeTarget: 24 });

    // `index.processOrder` is the handler the CloudFormation template points at.
    const module = (await import(`${join(root, 'dist', 'api', 'index.js')}?parity=${Date.now()}`)) as {
      processOrder?: () => Promise<string>;
    };
    expect(await module.processOrder?.()).toBe('shared');
  });
});

// These are the installed SDK packages, not AWS service fakes. No SDK request is made.
test('single and split artifacts load their SDK from the promised runtime or from their own bytes', async () => {
  const [withSdk, withoutSdk, withClientOnly] = await Promise.all([createRoot(), createRoot(), createRoot()]);
  const sdkModules = join(import.meta.dir, '../../node_modules');
  await symlink(sdkModules, join(withSdk, 'node_modules'), 'junction');
  await mkdir(join(withClientOnly, 'node_modules/@aws-sdk'), { recursive: true });
  await symlink(
    join(sdkModules, '@aws-sdk/client-dynamodb'),
    join(withClientOnly, 'node_modules/@aws-sdk/client-dynamodb'),
    'junction'
  );
  await Promise.all([withSdk, withoutSdk, withClientOnly].map((root) => mkdir(join(root, 'src'))));
  await Promise.all(
    [withSdk, withoutSdk, withClientOnly].flatMap((root) =>
      ['api', 'worker'].map((name) =>
        writeFile(
          join(root, 'src', `${name}.ts`),
          [
            "import { DynamoDBClient } from '@aws-sdk/client-dynamodb';",
            "import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';",
            'export const handler = () => {',
            "  const client = new DynamoDBClient({ region: 'eu-west-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });",
            '  const document = DynamoDBDocumentClient.from(client);',
            '  const result = { client: client.constructor.name, service: document.constructor.name, environment: process.env.NODE_ENV };',
            '  document.destroy(); return result;',
            '};'
          ].join('\n')
        )
      )
    )
  );

  const dependenciesToExcludeFromBundle = ['@aws-sdk/lib-dynamodb'];
  for (const [label, root, options, provided] of [
    ['installed', withSdk, { isLambda: true, nodeTarget: 24 }, false],
    ['not-installed', withoutSdk, { isLambda: true, nodeTarget: 24 }, true],
    // A bundled client and the runtime's lib-dynamodb would be two copies of the SDK in one function.
    ['partly-installed', withClientOnly, { isLambda: true, nodeTarget: 24 }, true],
    ['excluded', withSdk, { isLambda: true, nodeTarget: 24, dependenciesToExcludeFromBundle }, true],
    ['opted-out', withSdk, { isLambda: true, nodeTarget: 24, bundleAwsSdk: false }, true],
    ['explicit', withSdk, { isLambda: true, nodeTarget: 24, bundleAwsSdk: true }, false],
    ['container', withSdk, { isLambda: false, nodeTarget: 24 }, false],
    ['older', withSdk, { isLambda: true, nodeTarget: 16 }, false]
  ] as const) {
    await buildEsCode({
      sourcePath: join(root, 'src/api.ts'),
      distPath: join(root, 'single/index.js'),
      cwd: root,
      externals: [],
      sourceMaps: 'disabled',
      sourceMapBannerType: 'disabled',
      outputModuleFormat: 'esm',
      minify: true,
      createPackagingError,
      ...options,
      nodeTarget: String(options.nodeTarget)
    });
    await splitBundle({ root, entries: ['api', 'worker'], ...options });
    for (const [kind, source] of [
      ['single', join(root, 'single')],
      ['split', join(root, 'dist/api')]
    ] as const) {
      const runtime = await mkdtemp(join(tmpdir(), `stacktape-sdk-${label}-${kind}-`));
      temporaryDirectories.push(runtime);
      await cp(source, runtime, { recursive: true });
      const invoke = () =>
        spawnSync(
          process.env.npm_node_execpath || 'node',
          [
            '--input-type=module',
            '--eval',
            `import { handler } from ${JSON.stringify(pathToFileURL(join(runtime, 'index.js')).href)}; console.log(JSON.stringify(handler()));`
          ],
          {
            cwd: runtime,
            env: { ...process.env, NODE_ENV: 'runtime-only', NODE_PATH: '' },
            encoding: 'utf8',
            timeout: 10_000
          }
        );
      if (provided) {
        const bytes = await Promise.all(
          (await readdir(runtime, { recursive: true }))
            .filter((file) => file.endsWith('.js'))
            .map((file) => readFile(join(runtime, file), 'utf8'))
        );
        for (const name of ['@aws-sdk/client-dynamodb', '@aws-sdk/lib-dynamodb']) {
          expect(bytes.join('\n'), `${label}/${kind}: should import ${name}`).toMatch(new RegExp(`from ?"${name}"`));
        }
        const missingRuntime = invoke();
        expect(missingRuntime.status, `${label}/${kind}: should require the runtime SDK`).not.toBe(0);
        expect(missingRuntime.stderr).toContain('ERR_MODULE_NOT_FOUND');
        await symlink(sdkModules, join(runtime, 'node_modules'), 'junction');
      }
      const execution = invoke();
      expect(execution.status, `${label}/${kind}: ${execution.stderr}`).toBe(0);
      expect(JSON.parse(execution.stdout)).toEqual({
        client: DynamoDBClient.name,
        service: DynamoDBDocumentClient.name,
        environment: 'runtime-only'
      });
    }
  }
}, 30_000);

test('dependency rules select bundled bytes or runtime modules on both build paths', async () => {
  // The specifier is the package name unless a row says otherwise: a rule names the package, the import may name a
  // file inside it, and a scoped package's name has two segments. A `#` specifier is a subpath import the project's
  // `imports` map points at the package; the same rules apply to the package it names, and the artifact, which has no
  // such map, loads the package by name.
  const subpathImports = {
    '#dep': 'fixture-dep',
    '#conditional': { browser: './src/browser.js', node: { require: './src/cjs.js', import: 'fixture-dep' } },
    '#tools/*.js': '@acme/tools/*.js'
  };
  for (const [label, manifest, options, expected, packageName, specifier = packageName] of [
    ['pure', {}, {}, 'build-copy', 'fixture-dep'],
    ['native', { gypfile: true }, {}, 'runtime-copy', 'fixture-dep'],
    ['authored-external', {}, { dependenciesToExcludeFromBundle: ['fixture-dep'] }, 'runtime-copy', 'fixture-dep'],
    ['excluded', {}, { excludeDependencies: ['fixture-dep'] }, 'runtime-copy', 'fixture-dep'],
    ['wildcard', {}, { dependenciesToExcludeFromBundle: ['*'] }, 'runtime-copy', 'fixture-dep'],
    ['ignored', {}, {}, 'runtime-copy', 'pnpapi'],
    ['missing-manifest', undefined, {}, 'build-copy', 'fixture-dep'],
    [
      'scoped-subpath',
      {},
      { dependenciesToExcludeFromBundle: ['@acme/tools'] },
      'runtime-copy',
      '@acme/tools',
      '@acme/tools/deep.js'
    ],
    ['pure-subpath-import', {}, {}, 'build-copy', 'fixture-dep', '#dep'],
    ['native-subpath-import', { gypfile: true }, {}, 'runtime-copy', 'fixture-dep', '#dep'],
    [
      'authored-external-subpath-import',
      {},
      { dependenciesToExcludeFromBundle: ['fixture-dep'] },
      'runtime-copy',
      'fixture-dep',
      '#dep'
    ],
    [
      'excluded-conditional-subpath-import',
      {},
      { excludeDependencies: ['fixture-dep'] },
      'runtime-copy',
      'fixture-dep',
      '#conditional'
    ],
    [
      'scoped-wildcard-subpath-import',
      {},
      { dependenciesToExcludeFromBundle: ['@acme/tools'] },
      'runtime-copy',
      '@acme/tools',
      '#tools/deep.js'
    ]
  ] as const) {
    const root = await createRoot();
    const packageRoot = await writePackage({
      root,
      name: packageName,
      packageJson: manifest ?? {},
      files: { 'index.js': "module.exports = 'build-copy';", 'deep.js': "module.exports = 'build-copy';" }
    });
    if (manifest === undefined) await rm(join(packageRoot, 'package.json'));
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src/api.ts'), `import value from '${specifier}'; export const handler = () => value;`);
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'parity-fixture', private: true, imports: subpathImports })
    );
    const buildOptions = {
      excludeDependencies: 'excludeDependencies' in options ? [...options.excludeDependencies] : [],
      dependenciesToExcludeFromBundle:
        'dependenciesToExcludeFromBundle' in options ? [...options.dependenciesToExcludeFromBundle] : []
    };
    await buildEsCode({
      sourcePath: join(root, 'src/api.ts'),
      distPath: join(root, 'single/index.js'),
      cwd: root,
      externals: [],
      outputModuleFormat: 'esm',
      sourceMaps: 'disabled',
      sourceMapBannerType: 'disabled',
      createPackagingError,
      ...buildOptions
    });
    await splitBundle({ root, entries: ['api'], ...buildOptions });
    for (const source of [join(root, 'single'), join(root, 'dist/api')]) {
      const runtime = await mkdtemp(join(tmpdir(), `stacktape-dependency-${label}-`));
      temporaryDirectories.push(runtime);
      await cp(source, runtime, { recursive: true });
      // The dependency available to the runtime has different bytes. Loading the artifact tells us which it chose.
      await writePackage({
        root: runtime,
        name: packageName,
        files: { 'index.js': "module.exports = 'runtime-copy';", 'deep.js': "module.exports = 'runtime-copy';" }
      });
      const execution = spawnSync(
        process.env.npm_node_execpath || 'node',
        [
          '--input-type=module',
          '--eval',
          `import { handler } from ${JSON.stringify(pathToFileURL(join(runtime, 'index.js')).href)}; console.log(JSON.stringify(handler()));`
        ],
        { cwd: runtime, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8', timeout: 10_000 }
      );
      expect(execution.status, `${label}: ${execution.stderr}`).toBe(0);
      expect(JSON.parse(execution.stdout), label).toBe(expected);
    }
  }
}, 30_000);

test("a package's own subpath imports are bundled on both build paths", async () => {
  // Prisma 6's generated client loads itself with `require('#main-entry-point')`, a name only its own package.json
  // `imports` map defines. Two packages here map the same name to different files, and the `node` condition must win.
  const root = await createRoot();
  for (const name of ['first-client', 'second-client']) {
    await writePackage({
      root,
      name,
      packageJson: {
        main: 'default.js',
        imports: {
          '#main-entry-point': {
            require: { node: './node.js', browser: './browser.js', default: './node.js' },
            default: './node.js'
          }
        }
      },
      files: {
        'default.js': "module.exports = { ...require('#main-entry-point') };",
        'node.js': `exports.value = ${JSON.stringify(name)};`,
        'browser.js': "exports.value = 'browser';"
      }
    });
  }
  await mkdir(join(root, 'src'));
  await writeFile(
    join(root, 'src/api.ts'),
    [
      "import first from 'first-client';",
      "import second from 'second-client';",
      'export const handler = () => [first.value, second.value];'
    ].join('\n')
  );
  await buildEsCode({
    sourcePath: join(root, 'src/api.ts'),
    distPath: join(root, 'single/index.js'),
    cwd: root,
    externals: [],
    outputModuleFormat: 'esm',
    sourceMaps: 'disabled',
    sourceMapBannerType: 'disabled',
    createPackagingError
  });
  await splitBundle({ root, entries: ['api'] });
  for (const source of [join(root, 'single'), join(root, 'dist/api')]) {
    // The artifact runs without the project's node_modules, as it does once deployed.
    const runtime = await mkdtemp(join(tmpdir(), 'stacktape-subpath-imports-'));
    temporaryDirectories.push(runtime);
    await cp(source, runtime, { recursive: true });
    const execution = spawnSync(
      process.env.npm_node_execpath || 'node',
      [
        '--input-type=module',
        '--eval',
        `import { handler } from ${JSON.stringify(pathToFileURL(join(runtime, 'index.js')).href)}; console.log(JSON.stringify(handler()));`
      ],
      { cwd: runtime, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8', timeout: 10_000 }
    );
    expect(execution.status, `${basename(source)}: ${execution.stderr}`).toBe(0);
    expect(JSON.parse(execution.stdout)).toEqual(['first-client', 'second-client']);
  }
}, 30_000);

test('an ES module artifact without maps keeps eval("__dirname") and its own map links on both build paths', async () => {
  // Prisma 5 looks for its query engine from `eval("__dirname")`, which the build cannot redirect as it does a plain
  // `__dirname`. The project's own `__dirname`, common in ES modules, must keep working beside it.
  // Without a map the bundle ends in no map link, so the one the project's code writes must stay as it is.
  const root = await createRoot();
  await writePackage({ root, name: 'engine-finder', files: { 'index.js': 'exports.find = () => eval("__dirname");' } });
  await mkdir(join(root, 'src'));
  await writeFile(
    join(root, 'src/api.ts'),
    [
      "import { dirname } from 'node:path';",
      "import { fileURLToPath } from 'node:url';",
      "import { find } from 'engine-finder';",
      'const __filename = fileURLToPath(import.meta.url);',
      'const __dirname = dirname(__filename);',
      'export const link = (name) => `//# sourceMappingURL=${name}.js.map`;',
      "export const handler = () => [find(), __dirname, link('generated')];"
    ].join('\n')
  );
  await buildEsCode({
    sourcePath: join(root, 'src/api.ts'),
    distPath: join(root, 'single/index.js'),
    cwd: root,
    externals: [],
    outputModuleFormat: 'esm',
    sourceMaps: 'disabled',
    sourceMapBannerType: 'pre-compiled',
    createPackagingError
  });
  await splitBundle({ root, entries: ['api'] });
  for (const source of [join(root, 'single'), join(root, 'dist/api')]) {
    // Node.js reports a module's real path, so a temporary directory behind a link would not compare equal.
    const runtime = await realpath(await mkdtemp(join(tmpdir(), 'stacktape-eval-dirname-')));
    temporaryDirectories.push(runtime);
    await cp(source, runtime, { recursive: true });
    const execution = spawnSync(
      process.env.npm_node_execpath || 'node',
      [
        '--input-type=module',
        '--eval',
        `import { handler } from ${JSON.stringify(pathToFileURL(join(runtime, 'index.js')).href)}; console.log(JSON.stringify(handler()));`
      ],
      { cwd: runtime, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8', timeout: 10_000 }
    );
    expect(execution.status, `${basename(source)}: ${execution.stderr}`).toBe(0);
    expect(JSON.parse(execution.stdout)).toEqual([runtime, runtime, '//# sourceMappingURL=generated.js.map']);
  }
}, 30_000);

test('aliased sources and Node builtins execute from portable single and split artifacts', async () => {
  const artifacts: Record<string, Buffer>[] = [];
  for (let checkout = 0; checkout < 2; checkout++) {
    const root = await createRoot();
    await mkdir(join(root, 'src'));
    // A real installed package shadows this name. The authored path must win over package resolution.
    await writePackage({
      root,
      name: '@app/shared',
      files: { 'index.js': "exports.marker = 'shadow-package'; exports.payload = 'wrong';" }
    });
    const tsConfigPath = join(root, 'tsconfig.json');
    await writeFile(
      tsConfigPath,
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@app/*': ['src/*'] } } })
    );
    await writeFile(
      join(root, 'src/shared.ts'),
      "export const marker = 'aliased-source'; export const payload = 'shared'.repeat(4096);"
    );
    for (const name of ['api', 'worker']) {
      await writeFile(
        join(root, `src/${name}.ts`),
        // `__dirname` must name the directory the function runs from, not the one it was built in.
        "import { marker, payload } from '@app/shared'; import { basename } from 'node:path'; export const handler = () => ({ marker, size: payload.length, file: basename('/runtime/value'), directory: basename(__dirname) });"
      );
    }
    await buildEsCode({
      sourcePath: join(root, 'src/api.ts'),
      distPath: join(root, 'single/index.js'),
      cwd: root,
      tsConfigPath,
      externals: [],
      outputModuleFormat: 'esm',
      sourceMaps: 'external',
      sourceMapBannerType: 'pre-compiled',
      createPackagingError
    });
    await splitBundle({ root, entries: ['api', 'worker'], tsConfigPath });
    const bytes: Record<string, Buffer> = {};
    for (const [kind, source] of [
      ['single', join(root, 'single')],
      ['split', join(root, 'dist/api')]
    ] as const) {
      for (const relative of (await readdir(source, { recursive: true, withFileTypes: true })).filter((entry) =>
        entry.isFile()
      )) {
        const path = join(relative.parentPath, relative.name);
        bytes[`${kind}/${path.slice(source.length + 1).replaceAll('\\', '/')}`] = await readFile(path);
      }
      const runtime = await mkdtemp(join(tmpdir(), 'stacktape-portable-artifact-'));
      temporaryDirectories.push(runtime);
      await cp(source, runtime, { recursive: true });
      const execution = spawnSync(
        process.env.npm_node_execpath || 'node',
        [
          '--input-type=module',
          '--eval',
          `import { handler } from ${JSON.stringify(pathToFileURL(join(runtime, 'index.js')).href)}; console.log(JSON.stringify(handler()));`
        ],
        { cwd: runtime, encoding: 'utf8', timeout: 10_000 }
      );
      expect(execution.status, `${kind}: ${execution.stderr}`).toBe(0);
      expect(JSON.parse(execution.stdout)).toEqual({
        marker: 'aliased-source',
        size: 24576,
        file: 'value',
        directory: basename(runtime)
      });
    }
    artifacts.push(bytes);
  }
  expect(artifacts[1]).toEqual(artifacts[0]);
});
