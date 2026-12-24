import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const cliRoot = resolve(import.meta.dir, '../..');
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

// A stand-in `docker` that answers `info` with the scenario's engine and image store, keeps one buildx builder and records every
// command. Builder state lives in a file, so a create is visible to the next inspect. A build that starts from the
// previous image fails with the scenario's error.
const FAKE_DOCKER = `#!/bin/sh
printf '%s\\n' "$*" >> "$DOCKER_LOG"
case "$1 $2" in
  "info --format")
    [ "$FAKE_STORE" = unreachable ] && exit 1
    printf '"%s" "%s" ' "$FAKE_ENGINE" "$FAKE_CONTEXT"
    if [ "$FAKE_STORE" = containerd ]; then echo '[["driver-type","io.containerd.snapshotter.v1"]]'; else echo '[["Backing Filesystem","extfs"],["Supports d_type","true"]]'; fi ;;
  "buildx version") echo "github.com/docker/buildx $FAKE_BUILDX 0123456789" ;;
  "buildx inspect")
    [ -s "$BUILDER_FILE" ] || exit 1
    printf 'Name:   stacktape-builder\\nDriver: %s\\n' "$(cat "$BUILDER_FILE")" ;;
  "buildx rm") : > "$BUILDER_FILE" ;;
  "buildx create") echo docker-container > "$BUILDER_FILE" ;;
  "buildx build")
    case "$*" in *type=registry,ref=registry/repo:previous*) [ -n "$FAKE_BUILD_ERROR" ] && printf '%s\\n' "$FAKE_BUILD_ERROR" >&2 && exit 1 ;; esac ;;
  "image inspect") echo '[{"Id":"sha256:built","Size":1,"Created":"2026-01-01T00:00:00Z"}]' ;;
esac
previous=
for argument in "$@"; do
  [ "$previous" = --iidfile ] && printf 'sha256:built' > "$argument"
  previous=$argument
done
exit 0
`;

const BUILDER_CHOICE = `
    import {
      defaultBuilderReadsCurrentDockerfiles,
      ensureStacktapeBuilder,
      needsStacktapeBuilder
    } from './src/utils/docker';
    const frontend = await needsStacktapeBuilder({ builderImages: ['ghcr.io/railwayapp/railpack-frontend:v0.40.1'] });
    const plain = await needsStacktapeBuilder({ builderImages: [] });
    const registryCache = await needsStacktapeBuilder({ registryCache: true });
    if (frontend) await Promise.all([ensureStacktapeBuilder(), ensureStacktapeBuilder()]);
    const currentDockerfiles = await defaultBuilderReadsCurrentDockerfiles();
    console.log(JSON.stringify({ frontend, plain, registryCache, currentDockerfiles }));
  `;

const runScenario = async ({
  store,
  engine = '29.1.0',
  buildx = 'v0.30.1',
  context = 'default',
  builder,
  buildError = '',
  script = BUILDER_CHOICE
}: {
  store: string;
  engine?: string;
  buildx?: string;
  context?: string;
  builder?: string;
  buildError?: string;
  script?: string;
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'stacktape-docker-builder-'));
  temporaryDirectories.push(directory);
  await writeFile(join(directory, 'docker'), FAKE_DOCKER);
  await chmod(join(directory, 'docker'), 0o755);
  const log = join(directory, 'docker.log');
  const builderFile = join(directory, 'builder');
  await writeFile(builderFile, builder ?? '');
  const child = Bun.spawnSync(['bun', '-e', script], {
    cwd: cliRoot,
    env: {
      ...process.env,
      PATH: [directory, process.env.PATH].join(delimiter),
      DOCKER_LOG: log,
      BUILDER_FILE: builderFile,
      FAKE_STORE: store,
      FAKE_ENGINE: engine,
      FAKE_BUILDX: buildx,
      FAKE_CONTEXT: context,
      FAKE_BUILD_ERROR: buildError
    }
  });
  expect(child.exitCode, child.stderr.toString()).toBe(0);
  const commands = (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
  return {
    ...(JSON.parse(child.stdout.toString().trim().split('\n').at(-1)!) as {
      frontend: boolean;
      plain: boolean;
      registryCache: boolean;
      currentDockerfiles: boolean;
      built?: boolean;
      message?: string;
    }),
    commands,
    builder: (await readFile(builderFile, 'utf8')).trim()
  };
};

describe.skipIf(process.platform === 'win32')("Stacktape's buildx builder", () => {
  test('a frontend or registry-cached build on the classic image store gets the docker-container builder, created once', async () => {
    const result = await runScenario({ store: 'classic' });
    expect(result).toMatchObject({ frontend: true, plain: false, registryCache: true, builder: 'docker-container' });
    expect(result.commands.filter((command) => command.startsWith('info'))).toHaveLength(1);
    expect(result.commands.filter((command) => command.startsWith('buildx create'))).toEqual([
      'buildx create --name stacktape-builder --driver docker-container'
    ]);
  });

  test('the containerd image store keeps every build on the default builder', async () => {
    const result = await runScenario({ store: 'containerd' });
    expect(result).toMatchObject({ frontend: false, plain: false, registryCache: false });
    expect(result.commands.filter((command) => command.startsWith('buildx'))).toEqual(['buildx version']);
  });

  // Buildx 0.8 refuses the export on every store. Before Engine 29.1, the parser of the default builder does not know
  // all of the Dockerfile syntax that Stacktape's own builder reads.
  test.each([
    ['an old buildx', { buildx: 'v0.8.2' }, { registryCache: true, currentDockerfiles: true }],
    ["a distribution's buildx", { buildx: '0.12.1' }, { registryCache: false, currentDockerfiles: true }],
    ['an unreleased buildx', { buildx: 'dev' }, { registryCache: true, currentDockerfiles: true }],
    ["GitHub's engine", { engine: '28.0.4' }, { registryCache: true, currentDockerfiles: false }],
    ['an old engine', { engine: '20.10.24' }, { registryCache: true, currentDockerfiles: false }]
  ])('%s uses the default builder only for what it supports', async (_name, versions, expected) => {
    expect(await runScenario({ store: 'containerd', ...versions })).toMatchObject(expected);
  });

  test('a builder of that name with another driver is replaced, and a docker-container one is kept', async () => {
    const replaced = await runScenario({ store: 'classic', builder: 'docker' });
    expect(replaced.builder).toBe('docker-container');
    expect(replaced.commands).toContain('buildx rm stacktape-builder');
    const kept = await runScenario({ store: 'classic', builder: 'docker-container' });
    expect(kept.commands.some((command) => command.startsWith('buildx create'))).toBe(false);
  });

  // A pipeline may have selected another builder, as `docker/setup-buildx-action` does, so a CI build names its own.
  // Before version 23, `docker build` knows no `--load`. A CI machine that keeps its images must not build on the base
  // image of its first build, and Stacktape's own builder always asks the registry.
  test('a CI build uses buildx and takes its base images from the registry; a local build does neither', async () => {
    const script = `
      import { buildDockerImage } from './src/utils/docker';
      const build = (imageTag, cache) => buildDockerImage({ buildContextPath: '/context', imageTag, ...cache });
      await build('local', {});
      await build('own-cache', { imageCache: { previousImage: 'registry/repo:previous' } });
      await build('no-cache', { imageCache: { previousImage: undefined } });
      await build('registry-cache', { cacheFromRef: 'registry/repo:cache', cacheToRef: 'registry/repo:cache' });
      console.log('{}');
      process.exit(0);
    `;
    const buildsWith = async (store: string, context?: string) =>
      (await runScenario({ store, script, ...(context && { context }) })).commands
        .filter((command) => command.includes(' --load '))
        .map((command) => command.replace(/ --iidfile .*? -t /, ' -t ').replace(/ \S*context$/, ''));
    const imageCaches = (options: string) => [
      'build --load -t local',
      `buildx build ${options} -t own-cache --cache-from type=registry,ref=registry/repo:previous --cache-to type=inline`,
      `buildx build ${options} -t no-cache --cache-to type=inline`
    ];
    const dockerBuilder = '--builder default --load --pull';
    const stacktapeBuilder = '--builder stacktape-builder --load';
    const registryCache =
      '-t registry-cache --cache-from type=registry,ref=registry/repo:cache --cache-to type=registry,ref=registry/repo:cache,image-manifest=true,mode=max';
    expect(await buildsWith('classic')).toEqual([
      ...imageCaches(dockerBuilder),
      `buildx build ${stacktapeBuilder} ${registryCache}`
    ]);
    expect(await buildsWith('containerd')).toEqual([
      ...imageCaches(dockerBuilder),
      `buildx build ${dockerBuilder} ${registryCache}`
    ]);
    // Docker's own builder has the name of the context.
    expect(await buildsWith('containerd', 'desktop-linux')).toContain(
      `buildx build --builder desktop-linux --load --pull ${registryCache}`
    );
    // Without an answer, neither the name of Docker's builder nor what it supports is known.
    expect(await buildsWith('unreachable')).toEqual([
      ...imageCaches(stacktapeBuilder),
      `buildx build ${stacktapeBuilder} ${registryCache}`
    ]);
  });

  describe('a CI build that starts from the previous image', () => {
    const script = `
      import { buildDockerImage } from './src/utils/docker';
      const result = await buildDockerImage({
        buildContextPath: '/context',
        imageTag: 'web',
        imageCache: { previousImage: 'registry/repo:previous' }
      }).then(() => ({ built: true }), ({ message }) => ({ built: false, message }));
      console.log(JSON.stringify(result));
      process.exit(0);
    `;
    const build = async (buildError: string) => {
      const { commands, built, message } = await runScenario({ store: 'classic', script, buildError });
      return { built, message, builds: commands.filter((command) => command.startsWith('buildx build')) };
    };
    const blob = `blobs/sha256:${'a'.repeat(64)}`;

    test.each([
      [
        'refuses a layer',
        `ERROR: failed to build: failed to solve: failed to compute cache key: httpReadSeeker: failed open: unexpected status from GET request to https://registry/v2/repo/${blob}: 403 Forbidden`
      ],
      [
        "refuses a layer in ECR's own storage",
        'ERROR: failed to solve: httpReadSeeker: failed open: unexpected status from GET request to https://prod-eu-west-1-starport-layer-bucket.s3.eu-west-1.amazonaws.com/abc: 403 Forbidden'
      ],
      [
        'no longer has a layer',
        `error: failed to solve: could not fetch content sha256:${'a'.repeat(64)} from remote: not found`
      ]
    ])('is built once more without it when the registry %s', async (_name, buildError) => {
      const { built, builds } = await build(buildError);
      expect(built).toBe(true);
      expect(builds).toHaveLength(2);
      expect(builds[1]).toContain('--no-cache');
      expect(builds[1]).toContain('--cache-to type=inline');
      expect(builds[1]).not.toContain('--cache-from');
    });

    test.each([
      [
        'a failing command, whatever it prints',
        `#9 0.2 curl: https://registry/v2/repo/${blob}: 403\nERROR: failed to solve: process "/bin/sh -c curl -f https://registry/v2/repo/${blob}" did not complete successfully: exit code: 22`
      ],
      [
        'a missing file',
        'ERROR: failed to solve: failed to compute cache key: failed to calculate checksum of ref a::b: "/missing": not found'
      ],
      [
        'a Dockerfile it cannot parse',
        'ERROR: failed to solve: dockerfile parse error on line 3: unknown flag: --paths'
      ],
      [
        'a base image it may not read',
        `ERROR: failed to solve: httpReadSeeker: failed open: unexpected status from GET request to https://ghcr.io/v2/acme/base/${blob}: 403 Forbidden`
      ]
    ])('reports %s after one attempt', async (_name, buildError) => {
      const { built, message, builds } = await build(buildError);
      expect(built).toBe(false);
      expect(message).toContain(buildError.split('\n').at(-1)!);
      expect(builds).toHaveLength(1);
    });
  });

  test("an unanswered `docker info` keeps the default builder, except for a registry cache, which gets Stacktape's", async () => {
    expect(await runScenario({ store: 'unreachable' })).toMatchObject({
      frontend: false,
      plain: false,
      registryCache: true
    });
  });
});
