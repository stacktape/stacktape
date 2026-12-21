import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { compileFunction } from 'node:vm';
import {
  fitSsrWebRoutingFunctionCode,
  getSsrWebDefaultCommand,
  getSsrWebRoutingFunctionCode,
  getSsrWebStaticRouting,
  getStaticAssetCachePathPatterns
} from './ssr-web-shared';
import { getSsrWebHashedAssetDirectory } from '@domain-services/config-manager/utils/ssr-webs';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.map((directory) => rm(directory, { force: true, recursive: true })));
  temporaryDirectories.length = 0;
});

// A directory of assets needs a wildcard behaviour; a single file needs an exact one. Order is not asserted here:
// the listing is sorted in code, but a real directory cannot be made to list out of order on demand.
test('directories become wildcard cache behaviours and files stay exact', async () => {
  const assetsDirectory = await mkdtemp(join(tmpdir(), 'stacktape-ssr-assets-'));
  temporaryDirectories.push(assetsDirectory);
  await mkdir(join(assetsDirectory, '_next'));
  await writeFile(join(assetsDirectory, '_next', 'chunk.js'), 'chunk');
  await writeFile(join(assetsDirectory, 'favicon.ico'), 'icon');

  expect((await getStaticAssetCachePathPatterns(assetsDirectory)).sort()).toEqual(['_next/*', 'favicon.ico']);
});

const runRoutingFunction = (
  code: string,
  request: { method?: string; uri: string; headers?: Record<string, string> }
) => {
  const originGroups: unknown[] = [];
  const cf = { createRequestOriginGroup: (group: unknown) => originGroups.push(group) };
  const handler = compileFunction(`${code.replace("import cf from 'cloudfront';", '')}\nreturn handler;`, ['cf'])(
    cf
  ) as (event: unknown) => { uri: string; headers: Partial<Record<string, { value: string }>> };
  const headers = Object.fromEntries(
    Object.entries({ host: 'example.com', ...request.headers }).map(([name, value]) => [name, { value }])
  );
  const result = handler({ request: { method: request.method ?? 'GET', uri: request.uri, headers } });
  return {
    uri: result.uri,
    originalUri: result.headers['x-stacktape-original-uri']?.value,
    triesBucket: originGroups.length === 1
  };
};

const writeBucket = async (files: string[]) => {
  const bucketContentPath = await mkdtemp(join(tmpdir(), 'stacktape-ssr-bucket-'));
  temporaryDirectories.push(bucketContentPath);
  for (const file of files) {
    await mkdir(join(bucketContentPath, dirname(file)), { recursive: true });
    await writeFile(join(bucketContentPath, file), file);
  }
  return bucketContentPath;
};

const routingCode = async (files: string[], filesOnlyPathPatterns: string[] = []) =>
  getSsrWebRoutingFunctionCode({
    routing: await getSsrWebStaticRouting({
      bucketContentPath: await writeBucket(files),
      hashedAssetDirectory: '_astro'
    }),
    bucketOriginId: 'bucket',
    serverOriginId: 'server',
    filesOnlyPathPatterns
  });

test('pages map to the bucket keys they were built as, whatever the majority format', async () => {
  const code = await routingCode([
    'index.html',
    'about/index.html',
    'products/featured/index.html',
    'pricing.html',
    'LICENSE',
    'robots.txt',
    '404.html',
    '_astro/app.123.js'
  ]);
  expect(runRoutingFunction(code, { uri: '/' })).toEqual({ uri: '/index.html', originalUri: '/', triesBucket: true });
  expect(runRoutingFunction(code, { uri: '/about' }).uri).toBe('/about/index.html');
  expect(runRoutingFunction(code, { uri: '/about/' }).uri).toBe('/about/index.html');
  expect(runRoutingFunction(code, { uri: '/pricing' }).uri).toBe('/pricing.html');
  expect(runRoutingFunction(code, { uri: '/pricing/' }).uri).toBe('/pricing.html');
  expect(runRoutingFunction(code, { uri: '/LICENSE' }).uri).toBe('/LICENSE');
  expect(runRoutingFunction(code, { uri: '/robots.txt' }).uri).toBe('/robots.txt');
  // An on-demand route under a prerendered directory tries the bucket and falls back to the server.
  expect(runRoutingFunction(code, { uri: '/products/42' })).toEqual({
    uri: '/products/42/index.html',
    originalUri: '/products/42',
    triesBucket: true
  });
});

test('paths outside the bucket, writes and normalized paths go to the server unchanged', async () => {
  const code = await routingCode(['index.html', 'about/index.html']);
  expect(runRoutingFunction(code, { uri: '/search' })).toEqual({
    uri: '/search',
    originalUri: undefined,
    triesBucket: false
  });
  expect(runRoutingFunction(code, { method: 'POST', uri: '/about' }).triesBucket).toBe(false);
  expect(runRoutingFunction(code, { uri: '/about//' }).triesBucket).toBe(false);
  expect(runRoutingFunction(code, { uri: '/about/../admin' }).triesBucket).toBe(false);
  expect(runRoutingFunction(code, { uri: '/about/%2e%2e/admin' }).triesBucket).toBe(false);
  // A viewer can't choose the path the server renders.
  expect(
    runRoutingFunction(code, { uri: '/search', headers: { 'x-stacktape-original-uri': '/admin' } }).originalUri
  ).toBeUndefined();
});

test('behaviors with a cache policy that cannot key on the original path serve only files from the bucket', async () => {
  const code = await routingCode(['index.html', 'about/index.html', 'robots.txt', 'LICENSE', 'docs/index.html'], ['*']);
  expect(runRoutingFunction(code, { uri: '/about' })).toEqual({
    uri: '/about',
    originalUri: undefined,
    triesBucket: false
  });
  expect(runRoutingFunction(code, { uri: '/' }).triesBucket).toBe(false);
  expect(runRoutingFunction(code, { uri: '/robots.txt' })).toEqual({
    uri: '/robots.txt',
    originalUri: undefined,
    triesBucket: true
  });
  expect(runRoutingFunction(code, { uri: '/LICENSE' }).triesBucket).toBe(true);

  const docsOnly = await routingCode(['index.html', 'about/index.html', 'docs/index.html'], ['/docs*']);
  expect(runRoutingFunction(docsOnly, { uri: '/docs/' }).triesBucket).toBe(false);
  expect(runRoutingFunction(docsOnly, { uri: '/about/' }).uri).toBe('/about/index.html');
});

test('pages whose name contains a dot are not taken for files', async () => {
  const code = await routingCode(['index.html', 'docs/v1.2/index.html', 'notes/1.0.html', 'docs/app.js']);
  expect(runRoutingFunction(code, { uri: '/docs/v1.2' }).uri).toBe('/docs/v1.2/index.html');
  expect(runRoutingFunction(code, { uri: '/notes/1.0' }).uri).toBe('/notes/1.0.html');
  expect(runRoutingFunction(code, { uri: '/docs/app.js' }).uri).toBe('/docs/app.js');
});

test('the routing function stays within the CloudFront Functions size limit', async () => {
  const files = ['index.html', ...Array.from({ length: 200 }, (_, index) => `${'文'.repeat(20)}${index}`)];
  const { code, dropped } = fitSsrWebRoutingFunctionCode({
    routing: await getSsrWebStaticRouting({
      bucketContentPath: await writeBucket(files),
      hashedAssetDirectory: '_astro'
    }),
    bucketOriginId: 'bucket',
    serverOriginId: 'server'
  });
  expect(Buffer.byteLength(code)).toBeLessThanOrEqual(10_000);
  expect(dropped.length).toBeGreaterThan(0);
  expect(dropped.length).toBeLessThan(200);
  expect(runRoutingFunction(code, { uri: '/about' }).uri).toBe('/about/index.html');
});

test('sites built as page.html files use that format by default', async () => {
  const code = await routingCode(['index.html', 'about.html', 'blog.html', 'docs/index.html', 'docs/intro.html']);
  expect(runRoutingFunction(code, { uri: '/about' }).uri).toBe('/about.html');
  expect(runRoutingFunction(code, { uri: '/docs/intro' }).uri).toBe('/docs/intro.html');
  expect(runRoutingFunction(code, { uri: '/docs' }).uri).toBe('/docs/index.html');
  expect(runRoutingFunction(code, { uri: '/docs/' }).uri).toBe('/docs/index.html');
});

// Current SolidStart and TanStack Start build with plain Vite; apps still configured through Vinxi's `app.config.ts`
// (SolidStart 1, the Stacktape starters) keep the Vinxi commands, and TanStack's Vinxi build keeps `_build`.
test('SolidStart and TanStack Start build with Vite unless the app still has a Vinxi app config', async () => {
  const viteApp = await mkdtemp(join(tmpdir(), 'stacktape-vite-app-'));
  const vinxiApp = await mkdtemp(join(tmpdir(), 'stacktape-vinxi-app-'));
  temporaryDirectories.push(viteApp, vinxiApp);
  await writeFile(join(vinxiApp, 'app.config.ts'), 'export default {};');

  for (const resourceType of ['solidstart-web', 'tanstack-web'] as const) {
    expect(getSsrWebDefaultCommand({ resourceType, appDirectoryPath: viteApp, kind: 'build' })).toBe('vite build');
    expect(getSsrWebDefaultCommand({ resourceType, appDirectoryPath: viteApp, kind: 'dev' })).toBe('vite dev');
    expect(getSsrWebDefaultCommand({ resourceType, appDirectoryPath: vinxiApp, kind: 'build' })).toBe('vinxi build');
    expect(getSsrWebDefaultCommand({ resourceType, appDirectoryPath: vinxiApp, kind: 'dev' })).toBe('vinxi dev');
  }
  expect(getSsrWebDefaultCommand({ resourceType: 'nuxt-web', appDirectoryPath: vinxiApp, kind: 'build' })).toBe(
    'nuxt build'
  );
  expect(getSsrWebHashedAssetDirectory({ resourceType: 'tanstack-web', appDirectoryPath: viteApp })).toBe('assets');
  expect(getSsrWebHashedAssetDirectory({ resourceType: 'tanstack-web', appDirectoryPath: vinxiApp })).toBe('_build');
  expect(getSsrWebHashedAssetDirectory({ resourceType: 'solidstart-web', appDirectoryPath: viteApp })).toBe('_build');
});
