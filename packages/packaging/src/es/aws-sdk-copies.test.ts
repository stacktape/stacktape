/*
 * Which AWS SDK a Lambda function runs when the configuration does not say.
 *
 * Each case builds functions with both bundlers and runs them beside the SDK of a Lambda runtime. The stand-in
 * packages behave like the real ones where it matters: a client works only with a Smithy core of its own version, and
 * `lib-storage` only with a client of its own version. A function that mixes two copies throws.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildEsCode } from '../bundlers/es';
import type { CreatePackagingError } from '../runtime-contracts';
import { buildSplitBundle } from '../split-bundler/bundler';

const PROJECT = '3.895.0';
const RUNTIME = '3.1171.0';

const temporaryDirectories: string[] = [];
const createPackagingError: CreatePackagingError = ({ message }) => new Error(message);

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const writeFiles = (root: string, files: Record<string, string>) =>
  Promise.all(
    Object.entries(files).map(async ([path, contents]) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), contents);
    })
  );

const installed = (name: string, version: string, source: string, manifest: Record<string, unknown> = {}) => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({ name, version, main: 'index.js', ...manifest }),
  [`node_modules/${name}/index.js`]: source
});

const core = (version: string) => installed('@smithy/core', version, `exports.version = ${JSON.stringify(version)};`);
const client = (version: string) =>
  installed(
    '@aws-sdk/client-s3',
    version,
    `const core = require('@smithy/core');
exports.S3Client = class {
  constructor() {
    this.version = ${JSON.stringify(version)};
    if (core.version !== this.version) throw new Error('A client of ' + this.version + ' with a core of ' + core.version);
  }
};
${version === RUNTIME ? 'exports.RenameObjectCommand = class { version = "3.1171.0"; };' : ''}`,
    { dependencies: { '@smithy/core': version } }
  );
const storage = (version: string) =>
  installed(
    '@aws-sdk/lib-storage',
    version,
    `require('@aws-sdk/client-s3');
exports.upload = (client) => {
  if (client.version !== ${JSON.stringify(version)}) throw new Error('A helper of ${version} with a client of ' + client.version);
  return client.version;
};`,
    { peerDependencies: { '@aws-sdk/client-s3': `^${version}` } }
  );
const sdk = (version: string) => ({ ...core(version), ...client(version), ...storage(version) });
/** Installs packages inside another one, as npm does when the project already has another version of them. */
const nestedIn = (name: string, files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).map(([path, contents]) => [`node_modules/${name}/${path}`, contents]));
const project = (dependencies: Record<string, string>) => ({
  'package.json': JSON.stringify({ name: 'fixture', private: true, dependencies })
});

const declared = { '@aws-sdk/client-s3': `^${PROJECT}`, '@aws-sdk/lib-storage': `^${PROJECT}` };
const CLIENT = "import { S3Client } from '@aws-sdk/client-s3';\n";
const UPLOAD = "import { upload } from '@aws-sdk/lib-storage';\n";
const UPLOAD_HANDLER = `${CLIENT}${UPLOAD}export const handler = async () => upload(new S3Client());`;
const WRAPPER = installed(
  'upload-wrapper',
  '1.0.0',
  "const { upload } = require('@aws-sdk/lib-storage'); exports.send = (client) => upload(client);"
);
const WRAPPER_HANDLER = `${CLIENT}import { send } from 'upload-wrapper';
export const handler = async () => send(new S3Client());`;

type Options = { bundleAwsSdk?: boolean; excludeDependencies?: string[]; dependenciesToExcludeFromBundle?: string[] };
type Case = {
  files: Record<string, string>;
  handler: string;
  options?: Options;
  /** What the artifact finds at run time besides the runtime's SDK: a layer, or a package installed beside it. */
  provided?: Record<string, string>;
  expected: typeof PROJECT | typeof RUNTIME;
};

const invoke = async (artifact: string, provided: Record<string, string>) => {
  const runtime = await mkdtemp(join(tmpdir(), 'stacktape-sdk-runtime-'));
  temporaryDirectories.push(runtime);
  await writeFiles(runtime, { ...sdk(RUNTIME), ...provided });
  await cp(artifact, join(runtime, 'task'), { recursive: true });
  const { stdout, stderr } = spawnSync(
    process.env.npm_node_execpath || 'node',
    [
      '--input-type=module',
      '--eval',
      `const module = await import(${JSON.stringify(pathToFileURL(join(runtime, 'task/index.js')).href)});
console.log(await (module.handler ?? module.default.handler)());`
    ],
    { cwd: runtime, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8', timeout: 10_000 }
  );
  return stdout.trim() || stderr;
};

const run = async ({ files, handler, options = {}, provided = {} }: Case) => {
  const root = await mkdtemp(join(tmpdir(), 'stacktape-sdk-copies-'));
  temporaryDirectories.push(root);
  await writeFiles(root, { ...files, 'src/api.js': handler, 'src/worker.js': UPLOAD_HANDLER });
  const buildSingle = async (outputModuleFormat: 'esm' | 'cjs') => {
    await buildEsCode({
      sourcePath: join(root, 'src/api.js'),
      distPath: join(root, outputModuleFormat, 'index.js'),
      cwd: root,
      externals: [],
      sourceMaps: 'disabled',
      sourceMapBannerType: 'disabled',
      outputModuleFormat,
      isLambda: true,
      nodeTarget: '24',
      createPackagingError,
      ...options
    });
    return invoke(join(root, outputModuleFormat), provided);
  };
  const esm = await buildSingle('esm');
  const cjs = await buildSingle('cjs');
  await buildSplitBundle({
    entrypoints: ['api', 'worker'].map((name) => ({
      name,
      jobName: name,
      entryfilePath: join(root, 'src', `${name}.js`),
      distFolderPath: join(root, 'dist', name)
    })),
    sharedOutdir: join(root, 'shared'),
    cwd: root,
    sourceMaps: 'disabled',
    nodeTarget: 24,
    installDependencies: async () => {},
    createPackagingError: ({ message }) => new Error(message),
    ...options
  });
  const [split, neighbour] = await Promise.all(
    ['api', 'worker'].map((name) => invoke(join(root, 'dist', name), provided))
  );
  return { esm, cjs, split, neighbour };
};

const cases: Record<string, Case> = {
  'bundles the SDK a project declares and installs once': {
    files: { ...project(declared), ...sdk(PROJECT) },
    handler: UPLOAD_HANDLER,
    expected: PROJECT
  },
  'bundles an SDK that a declared package brings for itself': {
    files: {
      ...project({ ...declared, adapter: '1.0.0' }),
      ...sdk(PROJECT),
      ...installed('adapter', '1.0.0', "exports.send = require('@aws-sdk/lib-storage').upload;", {
        dependencies: declared
      })
    },
    handler: `${CLIENT}import { send } from 'adapter';\nexport const handler = async () => send(new S3Client());`,
    expected: PROJECT
  },
  'leaves the SDK to Lambda when a helper is loaded by a computed name': {
    files: { ...project({ '@aws-sdk/client-s3': `^${PROJECT}` }), ...sdk(PROJECT) },
    handler: `${CLIENT}const helper = ['@aws-sdk', 'lib-storage'].join('/');
export const handler = async () => (await import(helper)).upload(new S3Client());`,
    expected: RUNTIME
  },
  'leaves the SDK to Lambda when a helper is loaded through createRequire': {
    files: { ...project({ '@aws-sdk/client-s3': `^${PROJECT}` }), ...sdk(PROJECT) },
    handler: `${CLIENT}import { createRequire } from 'node:module';
const load = createRequire(process.cwd() + '/');
export const handler = async () => load('@aws-sdk/lib-storage').upload(new S3Client());`,
    expected: RUNTIME
  },
  'leaves the SDK to Lambda when a layer supplies a package that uses it': {
    files: { ...project({ ...declared, 'upload-wrapper': '1.0.0' }), ...sdk(PROJECT), ...WRAPPER },
    handler: WRAPPER_HANDLER,
    options: { excludeDependencies: ['upload-wrapper'] },
    provided: WRAPPER,
    expected: RUNTIME
  },
  'leaves the SDK to Lambda when a package that uses it is installed beside the bundle': {
    files: { ...project({ ...declared, 'upload-wrapper': '1.0.0' }), ...sdk(PROJECT), ...WRAPPER },
    handler: WRAPPER_HANDLER,
    options: { dependenciesToExcludeFromBundle: ['upload-wrapper'] },
    provided: WRAPPER,
    expected: RUNTIME
  },
  'leaves the SDK to Lambda when the bundle itself keeps an installed package out': {
    files: {
      ...project({ ...declared, 'native-wrapper': '1.0.0' }),
      ...sdk(PROJECT),
      ...installed('native-wrapper', '1.0.0', '', { gypfile: true })
    },
    handler: `${CLIENT}import { send } from 'native-wrapper';\nexport const handler = async () => send(new S3Client());`,
    provided: installed('native-wrapper', '1.0.0', "exports.send = require('@aws-sdk/lib-storage').upload;"),
    expected: RUNTIME
  },
  'leaves the SDK to Lambda when two versions of a client are installed': {
    files: {
      ...project({ '@aws-sdk/client-s3': `^${PROJECT}`, '@aws-sdk/lib-storage': `^${PROJECT}`, adapter: '1.0.0' }),
      ...sdk(PROJECT),
      ...installed('adapter', '1.0.0', "exports.send = require('@aws-sdk/lib-storage').upload;", {
        dependencies: { '@aws-sdk/client-s3': RUNTIME, '@aws-sdk/lib-storage': RUNTIME }
      }),
      ...nestedIn('adapter', sdk(RUNTIME))
    },
    handler: `${CLIENT}import { send } from 'adapter';\nexport const handler = async () => send(new S3Client());`,
    expected: RUNTIME
  },
  'leaves the SDK to Lambda when a helper asks for another version of the installed client': {
    files: { ...project(declared), ...core(PROJECT), ...client(PROJECT), ...storage(RUNTIME) },
    handler: UPLOAD_HANDLER,
    expected: RUNTIME
  },
  'leaves the SDK to Lambda when only another package brought the client the project imports': {
    files: {
      ...project({ 'local-upload-helper': '1.0.0' }),
      ...sdk(PROJECT),
      ...installed('local-upload-helper', '1.0.0', '', { dependencies: declared })
    },
    handler: `import { RenameObjectCommand } from '@aws-sdk/client-s3';
export const handler = async () => new RenameObjectCommand().version;`,
    expected: RUNTIME
  },
  "leaves the SDK to Lambda when one of the SDK's own packages is excluded": {
    files: { ...project(declared), ...sdk(PROJECT) },
    handler: UPLOAD_HANDLER,
    options: { excludeDependencies: ['@smithy/core'] },
    expected: RUNTIME
  },
  'leaves the SDK to Lambda when it is installed only in part': {
    files: {
      ...project(declared),
      ...core(PROJECT),
      'node_modules/@aws-sdk/client-s3/package.json': client(PROJECT)['node_modules/@aws-sdk/client-s3/package.json']!
    },
    handler: UPLOAD_HANDLER,
    expected: RUNTIME
  },
  'leaves the SDK to Lambda when OpenTelemetry has to patch it': {
    files: {
      ...project({ ...declared, '@opentelemetry/instrumentation-aws-sdk': '1.0.0' }),
      ...sdk(PROJECT),
      ...installed('@opentelemetry/instrumentation-aws-sdk', '1.0.0', 'exports.enable = () => {};')
    },
    handler: `import { enable } from '@opentelemetry/instrumentation-aws-sdk';\nenable();\n${UPLOAD_HANDLER}`,
    expected: RUNTIME
  },
  'bundles the SDK without checking it when the configuration says so': {
    files: { ...project({}), ...sdk(PROJECT) },
    handler: UPLOAD_HANDLER,
    options: { bundleAwsSdk: true },
    expected: PROJECT
  },
  'leaves the SDK to Lambda when the configuration says so': {
    files: { ...project(declared), ...sdk(PROJECT) },
    handler: UPLOAD_HANDLER,
    options: { bundleAwsSdk: false },
    expected: RUNTIME
  }
};

describe('the AWS SDK a function runs by default', () => {
  test.each(Object.entries(cases))('%s', async (_name, setup) => {
    const { expected } = setup;
    expect(await run(setup)).toEqual({ esm: expected, cjs: expected, split: expected, neighbour: expected });
  });
});
