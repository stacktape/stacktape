import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import {
  describeNextPackagingError,
  ensureLambdaSharp,
  exemptApiRoutesFromSlashRedirect,
  getWindowsNextBuildCommand,
  hasDefaultPrismaSchema,
  readInstalledNextVersion,
  selectOpenNextRelease,
  warnIfNextVersionUnsupported
} from './nextjs-web';

describe('Windows Next.js build command', () => {
  test('selects the compatible build command for installed Next versions', () => {
    for (const [version, prefix] of [
      ['14.2.35', 'npx next build &&'],
      ['15.5.0', 'npx next build &&'],
      ['16.1.0', 'npx next build --webpack &&'],
      [undefined, 'npx next build &&']
    ] as const) {
      expect(getWindowsNextBuildCommand(version)).toStartWith(prefix);
    }
  });
});

describe('OpenNext release for a Next.js version', () => {
  test('moves to OpenNext 4 exactly where Next.js changed its image code', () => {
    for (const nextVersion of [
      undefined,
      '14.2.35',
      '15.0.8',
      '15.4.11',
      '15.5.15',
      '15.6.0-canary.60',
      '16.0.11',
      '16.1.7',
      '16.2.4'
    ]) {
      expect(selectOpenNextRelease(nextVersion).package).toBe('@opennextjs/aws@3.10.4');
    }
    for (const nextVersion of ['15.5.16', '15.5.31', '16.2.5', '16.3.0-canary.7', '16.5.3', '17.0.0']) {
      expect(selectOpenNextRelease(nextVersion).package).toBe('@opennextjs/aws@4.3.1');
    }
  });

  test('exempts API routes from slash redirects only for versions OpenNext 3 could build', () => {
    const exempts = (nextVersion: string) => selectOpenNextRelease(nextVersion).needsApiSlashExemption;
    for (const nextVersion of ['15.5.16', '15.5.31', '16.2.5', '16.3.0', '16.4.6']) {
      expect([nextVersion, exempts(nextVersion)]).toEqual([nextVersion, true]);
    }
    // OpenNext 3 has the exemption itself.
    for (const nextVersion of ['15.5.15', '16.2.4']) {
      expect([nextVersion, exempts(nextVersion)]).toEqual([nextVersion, false]);
    }
    for (const nextVersion of ['16.5.0', '16.5.3', '16.10.0', '17.0.0']) {
      expect([nextVersion, exempts(nextVersion)]).toEqual([nextVersion, false]);
    }
  });
});

describe('Next.js packaging diagnostics', () => {
  test('keeps the actionable child-process failure in the user-visible error', () => {
    expect(describeNextPackagingError('website', new Error('Next.js build exited with code 1.'))).toBe(
      'Error when packaging nextjs-web "website".\nNext.js build exited with code 1.'
    );
  });
});

describe('Next.js Prisma prerequisite', () => {
  test('detects only the conventional application-local Prisma schema', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'stacktape-next-prisma-'));
    try {
      expect(hasDefaultPrismaSchema(directory)).toBeFalse();
      await mkdir(join(directory, 'prisma'));
      await writeFile(join(directory, 'prisma', 'schema.prisma'), 'generator client { provider = "prisma-client-js" }');
      expect(hasDefaultPrismaSchema(directory)).toBeTrue();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

const warningsFor = async ({ installedVersion, now }: { installedVersion: string; now: Date }) => {
  // The version is resolved like OpenNext does: from the application directory up, so a hoisted install counts.
  const workspace = await mkdtemp(join(tmpdir(), 'stacktape-next-support-'));
  try {
    await mkdir(join(workspace, 'node_modules', 'next'), { recursive: true });
    await writeFile(
      join(workspace, 'node_modules', 'next', 'package.json'),
      JSON.stringify({ version: installedVersion })
    );
    await mkdir(join(workspace, 'apps', 'web'), { recursive: true });
    const warnings: string[] = [];
    warnIfNextVersionUnsupported({
      resourceName: 'web',
      nextVersion: await readInstalledNextVersion(join(workspace, 'apps', 'web')),
      warn: (message) => warnings.push(message),
      now
    });
    return warnings;
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
};

describe('Next.js support policy warning', () => {
  test('stays quiet for a major the Next.js team still supports', async () => {
    expect(await warningsFor({ installedVersion: '16.0.1', now: new Date('2026-10-23T12:00:00Z') })).toEqual([]);
    // A major newer than the release-date table is newer than every supported major.
    expect(await warningsFor({ installedVersion: '17.0.0', now: new Date('2026-10-23T12:00:00Z') })).toEqual([]);
  });

  test('warns once for a major past its two years of support', async () => {
    expect(await warningsFor({ installedVersion: '15.5.6', now: new Date('2026-10-23T12:00:00Z') })).toEqual([
      '`web` uses Next.js 15, which is no longer supported by the Next.js team and gets no security fixes. ' +
        'Upgrade to Next.js 16. See https://nextjs.org/support-policy.'
    ]);
    // A major older than the release-date table is long past its support.
    expect(await warningsFor({ installedVersion: '11.1.4', now: new Date('2026-10-23T12:00:00Z') })).toHaveLength(1);
  });

  test('ends support two years after the release date', async () => {
    // Next.js 15 was released on 2024-10-21.
    expect(await warningsFor({ installedVersion: '15.0.0-canary.3', now: new Date('2026-10-21T00:00:00Z') })).toEqual(
      []
    );
    expect(await warningsFor({ installedVersion: '15.0.0', now: new Date('2026-10-21T00:00:01Z') })).toHaveLength(1);
  });
});

describe('sharp in the image function', () => {
  // The start of a Linux x64 program or library; byte 18 is the processor.
  const linuxX64Binary = Buffer.alloc(64);
  linuxX64Binary.write('7f454c46', 'hex');
  linuxX64Binary[18] = 0x3e;
  const linuxMuslBinary = Buffer.concat([linuxX64Binary, Buffer.from('\0libc.musl-x86_64.so.1\0')]);
  const macBinary = Buffer.from('cffaedfe', 'hex');

  const platformPackages = (platform: string, manifest: object, binary: Buffer) => ({
    [`@img/sharp-${platform}/package.json`]: JSON.stringify({ name: `@img/sharp-${platform}`, ...manifest }),
    [`@img/sharp-${platform}/lib/sharp-${platform}-0.35.6.node`]: binary,
    [`@img/sharp-libvips-${platform}/package.json`]: JSON.stringify({
      name: `@img/sharp-libvips-${platform}`,
      ...manifest
    }),
    [`@img/sharp-libvips-${platform}/lib/libvips-cpp.so.8.18.8`]: binary
  });
  const javaScript = {
    'sharp/package.json': JSON.stringify({ name: 'sharp', version: '0.35.6' }),
    'sharp/dist/index.cjs': '',
    '@img/colour/package.json': JSON.stringify({ name: '@img/colour', version: '1.1.0' })
  };
  const linux = platformPackages('linux-x64', { os: ['linux'], cpu: ['x64'], libc: ['glibc'] }, linuxX64Binary);
  const musl = platformPackages('linuxmusl-x64', { os: ['linux'], cpu: ['x64'], libc: ['musl'] }, linuxMuslBinary);
  const mac = platformPackages('darwin-arm64', { os: ['darwin'], cpu: ['arm64'] }, macBinary);
  const without = (files: Record<string, string | Buffer>, name: string) =>
    Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith(name)));

  /** Prepares an image function OpenNext left with `installed`, where the Lambda build image would install `fromLambdaImage`. */
  const prepare = async (
    installed: Record<string, string | Buffer>,
    fromLambdaImage: Record<string, string | Buffer> = {}
  ) => {
    const imageFunctionPath = await mkdtemp(join(tmpdir(), 'stacktape-next-sharp-'));
    const nodeModulesPath = join(imageFunctionPath, 'node_modules');
    const write = async (files: Record<string, string | Buffer>) => {
      for (const [path, contents] of Object.entries(files)) {
        await mkdir(dirname(join(nodeModulesPath, path)), { recursive: true });
        await writeFile(join(nodeModulesPath, path), contents);
      }
    };
    const reinstalled: string[] = [];
    try {
      await write(installed);
      await ensureLambdaSharp({
        resourceName: 'web',
        imageFunctionPath,
        installSharpForLambda: async ({ name, version }) => {
          reinstalled.push(`${name}@${version}`);
          await write(fromLambdaImage);
        },
        createPackagingError: ({ message }) => new Error(message)
      });
      const packages = existsSync(join(nodeModulesPath, '@img')) ? await readdir(join(nodeModulesPath, '@img')) : [];
      return { reinstalled, packages: packages.toSorted() };
    } finally {
      await rm(imageFunctionPath, { recursive: true, force: true });
    }
  };
  const lambdaPackages = ['colour', 'sharp-libvips-linux-x64', 'sharp-linux-x64'];

  test('is used as installed when it has the binaries Lambda loads, without those of other platforms', async () => {
    const expected = { reinstalled: [], packages: lambdaPackages };
    expect(await prepare({ ...javaScript, ...linux })).toEqual(expected);
    expect(await prepare({ ...javaScript, ...linux, ...musl, ...mac })).toEqual(expected);
  });

  test.each([
    ['no binary, as with `omit=optional`', {}],
    ['only the binaries of this machine', mac],
    ['only the binaries for Alpine', musl],
    ['no libvips', without(linux, '@img/sharp-libvips')],
    ['no addon', without(linux, '@img/sharp-linux-x64')]
  ])('is installed again for Lambda when npm left %s', async (_, binaries) => {
    expect(await prepare({ ...javaScript, ...binaries }, { ...javaScript, ...linux })).toEqual({
      reinstalled: ['sharp@0.35.6'],
      packages: lambdaPackages
    });
  });

  test('fails the packaging when the binaries are still missing', async () => {
    await expect(prepare(javaScript, javaScript)).rejects.toThrow(
      'The image function of nextjs-web "web" has no sharp 0.35.6 binary for Linux x64'
    );
    await expect(prepare(javaScript, { ...javaScript, ...without(linux, '@img/sharp-libvips') })).rejects.toThrow(
      '@img/sharp-libvips-linux-x64'
    );
  });

  test('accepts sharp 0.32, which keeps its binaries in its own directory', async () => {
    const sharp = { 'sharp/package.json': JSON.stringify({ name: 'sharp', version: '0.32.6' }) };
    const binaries = {
      'sharp/build/Release/sharp-linux-x64.node': linuxX64Binary,
      'sharp/vendor/8.14.5/linux-x64/lib/libvips-cpp.so.42': linuxX64Binary
    };
    expect(await prepare(sharp, { ...sharp, ...binaries })).toEqual({ reinstalled: ['sharp@0.32.6'], packages: [] });
    expect(await prepare({ ...sharp, ...binaries })).toEqual({ reinstalled: [], packages: [] });
  });
});

describe('trailing slash redirects of OpenNext 4', () => {
  // The start of `handleTrailingSlashRedirect` as OpenNext 4.3.1 builds it, minified and with OPEN_NEXT_DEBUG=true.
  // `test:ssr-web` checks the code of a real build.
  const builds = {
    minified:
      'function xue(t){if(new URL(t.rawPath,"http://localhost").host!=="localhost"||be.skipTrailingSlashRedirect)return!1;return!0}',
    debug: `function xue(event) {
  const url = new URL(event.rawPath, "http://localhost");
  if (
    // Someone is trying to redirect to a different origin, let's not do that
    url.host !== "localhost" || be.skipTrailingSlashRedirect
  ) {
    return false;
  }
  return true;
}`
  };

  test.each(Object.entries(builds))('leave API routes alone in a %s build', (_, code) => {
    const load = (source: string, skipTrailingSlashRedirect = false): ((rawPath: string) => boolean) =>
      runInNewContext(`${source}; (rawPath) => xue({ rawPath })`, { URL, be: { skipTrailingSlashRedirect } });
    const patched = exemptApiRoutesFromSlashRedirect(code)!;

    expect(load(code)('/api/webhook/')).toBe(true);
    for (const path of ['/api/webhook', '/api/webhook/']) expect([path, load(patched)(path)]).toEqual([path, false]);
    for (const path of ['/about', '/about/', '/api', '/apiary/']) {
      expect([path, load(patched)(path)]).toEqual([path, true]);
    }
    expect(load(patched, true)('/about/')).toBe(false);
  });

  test('are not changed when the code is not the expected one', () => {
    expect(exemptApiRoutesFromSlashRedirect('if(be.skipTrailingSlashRedirect)return!1')).toBeUndefined();
    expect(exemptApiRoutesFromSlashRedirect(builds.minified + builds.minified)).toBeUndefined();
  });
});
