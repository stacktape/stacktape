import type { StdTransformer } from '@utils/streams';
import type { StacktapeArgs } from 'src/config/cli/types';
import type { DockerBuildOutputArchitecture, ImageCache } from '@stacktape/packaging/runtime-contracts';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { capturedOutput, exec } from '@utils/exec';
import { transformToUnixPath } from '@utils/fs-utils';
import { getByteSize } from '@utils/misc';
import { CliError } from '@utils/errors';
import { validateEnvVariableValue } from '@utils/validation';
import { checkExecutableInPath } from './bin-executable';

const STACKTAPE_BUILDER_NAME = 'stacktape-builder';

type DockerPortBinding = { HostIp?: string; HostPort?: string };

type DockerPort = {
  IP: string;
  PrivatePort: number;
  PublicPort: number;
  Type: string;
};

type DockerMount = {
  Name?: string;
  Type: string;
  Source: string;
  Destination: string;
  Driver?: string;
  Mode: string;
  RW: boolean;
  Propagation: string;
};

/** The fields of `docker image inspect` that Stacktape reads. */
type DockerImageInspectInfo = {
  Id: string;
  Size: number;
  Created?: string | number;
};

type DockerContainerInspectInfo = {
  Id?: string;
  Created?: string;
  Path?: string;
  Args?: string[];
  State?: {
    Status?: string;
    Running?: boolean;
    ExitCode?: number;
    Error?: string;
    StartedAt?: string;
    FinishedAt?: string;
  };
  Image?: string;
  Name?: string;
  Names?: string[];
  HostConfig?: { NetworkMode?: string };
  Mounts?: DockerMount[];
  Config?: {
    Cmd?: string[];
    Image?: string;
    Labels?: Record<string, string>;
  };
  NetworkSettings?: {
    Ports?: Record<string, DockerPortBinding[] | null>;
    Networks?: Record<string, unknown>;
  };
};

type DockerContainerInfo = {
  Id: string;
  Names: string[];
  Image: string;
  ImageID: string;
  Command: string;
  Created: number;
  Ports: DockerPort[];
  Labels: Record<string, string>;
  State: string;
  Status: string;
  HostConfig: { NetworkMode: string };
  NetworkSettings: { Networks: Record<string, unknown> };
  Mounts: DockerMount[];
};

/**
 * Converts a Windows path to Docker-compatible mount path format.
 * On Windows, Docker Desktop accepts paths in the format:
 * - C:\Users\foo or C:/Users/foo (native Windows path - Docker translates it)
 * We just ensure forward slashes for consistency.
 * Unix paths are returned as-is with backslashes converted to forward slashes.
 */
const toDockerMountPath = (hostPath: string): string => {
  return transformToUnixPath(hostPath);
};

type ExecDockerOptions = {
  cwd?: string;
  skipHandleError?: boolean;
  /** Handed to Docker on standard input. The only safe way to pass a secret, see `dockerLogin`. */
  stdinInput?: string;
  /** Extra variables for the Docker CLI process itself. See `toDockerEnvPassthrough`. */
  env?: Record<string, string>;
  /** Redacted from the rejection this call throws. See the `exec` option of the same name. */
  redactedValues?: string[];
  /** Ends the command, and rejects, when it has not finished within this many milliseconds. */
  timeoutMs?: number;
};

type DockerImageReference = {
  id: string;
  repository: string;
  tag: string;
};

const splitLines = (value: string) =>
  value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

const parseJsonArray = <T>(value: string): T[] => {
  try {
    return JSON.parse(value || '[]');
  } catch {
    return [];
  }
};

/** A property of a thrown value, such as the `stderr` of a failed Docker process. */
const readErrorProperty = (err: unknown, property: 'stderr' | 'message' | 'shortMessage' | 'code'): unknown =>
  typeof err === 'object' && err !== null && property in err ? err[property] : undefined;

const includesErrorMessage = (err: unknown, patterns: string[]) => {
  return patterns.some((pattern) => {
    return (['stderr', 'message', 'shortMessage'] as const).some((property) => {
      const text = readErrorProperty(err, property);
      return typeof text === 'string' && text.includes(pattern);
    });
  });
};

const isNoSuchImageError = (err: unknown) =>
  includesErrorMessage(err, ['No such image', 'no such image', 'No such object']);

const isNoSuchContainerError = (err: unknown) =>
  includesErrorMessage(err, ['No such container', 'no such container', 'No such container: containers']);

const toUnixSeconds = (value?: string | number) => {
  if (!value) {
    return 0;
  }
  if (typeof value === 'number') {
    return value;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
};

const formatDuration = (ms: number) => {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0s';
  }
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.round(hours / 24);
  return `${days}d`;
};

const dockerNotInstalledError = (cause?: Error) =>
  new CliError({
    category: 'DOCKER',
    code: 'DOCKER_NOT_INSTALLED',
    message: 'Docker is not installed or not found in PATH.',
    hints: 'Install Docker Desktop from https://www.docker.com/products/docker-desktop/',
    cause
  });

/**
 * Asked before spawning rather than recognised afterwards, because no rejection is a stable signal: Node words it
 * `spawn docker ENOENT`, Bun `Executable not found in $PATH: "docker"`, and on Windows cross-spawn falls back to
 * cmd.exe, which exits 1 with "is not recognized as an internal or external command" — a sentence cmd prints in the
 * console's own language, so matching it only ever worked on English installations. A PATH lookup asks the same
 * question structurally and gives the same answer everywhere.
 */
const assertDockerIsInstalled = () => {
  if (!checkExecutableInPath('docker')) {
    throw dockerNotInstalledError();
  }
};

/**
 * The race the preflight cannot close: Docker present when `assertDockerIsInstalled` looked and gone by the time the
 * child was spawned. Both runtimes report that as an `ENOENT` spawn error; Bun's wording is kept as well because it
 * is Bun's own constant string rather than anything the operating system localizes.
 */
const isDockerNotInstalledError = (err: unknown) =>
  readErrorProperty(err, 'code') === 'ENOENT' || includesErrorMessage(err, ['Executable not found in $PATH: "docker"']);

const isDockerNotRunningError = (err: Error) => {
  const message = err.message?.toLowerCase() || '';
  const patterns = [
    // Unix/Linux patterns
    'connect enoent',
    'cannot connect to the docker daemon',
    'is the docker daemon running',
    'failed to dial grpc',
    // Windows Docker Desktop patterns
    'dockerdesktoplinuxengine',
    'the system cannot find the file specified',
    'error during connect',
    // Generic patterns
    'docker daemon is not running',
    'docker is not running',
    'unable to connect to docker'
  ];
  return patterns.some((pattern) => message.includes(pattern));
};

const handleDockerError = (err: Error, message?: string) => {
  // A caller handing on an error this function already classified keeps that classification.
  if (err instanceof CliError && err.code !== 'DOCKER_COMMAND_FAILED') throw err;
  if (isDockerNotInstalledError(err)) {
    throw dockerNotInstalledError(err);
  }
  if (isDockerNotRunningError(err)) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_NOT_RUNNING',
      message: 'Docker is not running.',
      hints: [
        'Make sure Docker Desktop is running.',
        process.platform === 'win32'
          ? 'If Docker is installed, start Docker Desktop.'
          : process.platform === 'darwin'
            ? 'If Docker is installed, start Docker Desktop from Applications.'
            : 'If Docker is installed, run `sudo systemctl start docker`.',
        'To install Docker, visit https://www.docker.com/products/docker-desktop/.'
      ],
      cause: err
    });
  }
  // Railpack's frontend on Docker's default builder with the classic image store. Stacktape routes such builds through
  // its own builder (`needsStacktapeBuilder`), so this remains only where that was not possible.
  if (/feature mergeop .*disabled/.test(err.message)) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_MERGE_OPERATION_UNSUPPORTED',
      message:
        "Docker's builder refused this build: it supports BuildKit's merge operation, which Railpack uses, only with the containerd image store.",
      hints: [
        'Turn on the containerd image store: in Docker Desktop, Settings > General > "Use containerd for pulling and storing images"; for Docker Engine, see https://docs.docker.com/engine/storage/containerd/.'
      ],
      cause: err
    });
  }
  if (err.message.includes('unauthenticated pull rate limit')) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_PULL_RATE_LIMITED',
      message: err.message,
      hints: [
        'To avoid rate limits, use the AWS ECR Public mirror instead of Docker Hub for base images.',
        'For example, replace `node:21` with `public.ecr.aws/docker/library/node:21`.',
        'Browse available images at https://gallery.ecr.aws/.'
      ],
      cause: err
    });
  }
  throw new CliError({
    category: 'DOCKER',
    code: 'DOCKER_COMMAND_FAILED',
    message: message || err.message,
    cause: err
  });
};

const getDockerArgsFromCli = (args: StacktapeArgs) => {
  return (args?.dockerArgs || [])
    .map((arg) => {
      const [argName, ...value] = arg.split(' ');
      return [argName, value.join(' ')];
    })
    .flat();
};

/**
 * Names Stacktape or the operating system needs for the Docker CLI process itself. A configured build argument or
 * container environment variable with one of these names cannot be handed to Docker through its environment without
 * changing how Docker itself runs — `DOCKER_BUILDKIT` selects the builder, `PATH` decides what the CLI can launch —
 * so the name is rejected rather than silently honored in one place and lost in the other.
 */
const reservedDockerCliEnvNames = () =>
  process.platform === 'win32'
    ? ['DOCKER_BUILDKIT', 'FORCE_COLOR', 'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC']
    : ['DOCKER_BUILDKIT', 'FORCE_COLOR', 'PATH'];

/** Windows resolves environment variable names case-insensitively; every other platform does not. */
const isReservedDockerCliEnvName = (name: string) =>
  reservedDockerCliEnvNames().includes(process.platform === 'win32' ? name.toUpperCase() : name);

/**
 * Docker reads a `--build-arg NAME` or `-e NAME` written without a value out of its own environment, and supplies
 * exactly the value it finds there to the Dockerfile `ARG` or to the container. Passing configured values that way
 * keeps them out of the Docker command line, which `/proc/<pid>/cmdline` on Linux and Process Explorer on Windows
 * show to every account on the machine, whereas the environment of the Docker CLI process is readable only by this
 * user and by root/Administrator.
 *
 * That is the whole of the guarantee: Stacktape does not put a configured build argument or container environment
 * value into an argument list, nor into any command, error, log or debug string it produces itself. A Dockerfile that
 * echoes its `ARG`s and an application that prints its own environment remain free to do so, and Stacktape passes
 * that output through unchanged.
 *
 * A value set here wins over a variable of the same name inherited from the Stacktape process, so what Docker reads
 * is always the configured value.
 */
const toDockerEnvPassthrough = (
  values: Record<string, unknown>,
  { flag, description }: { flag: '--build-arg' | '-e'; description: string }
) => {
  const env: Record<string, string> = {};
  const flags: string[] = [];
  for (const [name, value] of Object.entries(values || {})) {
    if (!name || name.includes('=')) {
      throw new CliError({
        category: 'CONFIG',
        code: 'CONFIG_DOCKER_ENV_NAME_INVALID',
        message: `${description} name "${name}" cannot be used: it is empty or contains "=".`
      });
    }
    if (isReservedDockerCliEnvName(name)) {
      throw new CliError({
        category: 'CONFIG',
        code: 'CONFIG_DOCKER_ENV_NAME_RESERVED',
        message: `${description} "${name}" uses a name reserved for the Docker CLI process itself.`,
        hints:
          "Stacktape passes these values through Docker's environment so they never appear on the command line. Rename this variable because it would change how Docker itself runs."
      });
    }
    env[name] = `${value}`;
    flags.push(flag, name);
  }
  return { env, flags };
};

const toBuildArgsPassthrough = (buildArgs: Record<string, string> | undefined) =>
  toDockerEnvPassthrough(buildArgs || {}, { flag: '--build-arg', description: 'Build argument' });

/**
 * BuildKit secrets, each read by Docker from this process's environment (`--secret id=NAME,env=NAME`). The same
 * name checks as build arguments apply; the flag differs.
 */
const toBuildSecretsPassthrough = (secrets: Record<string, string>) => {
  const { env } = toDockerEnvPassthrough(secrets || {}, { flag: '--build-arg', description: 'Build secret' });
  return { env, flags: Object.keys(secrets || {}).flatMap((name) => ['--secret', `id=${name},env=${name}`]) };
};

const toContainerEnvironmentPassthrough = (environment: Record<string, unknown>) => {
  Object.entries(environment || {}).forEach(([name, value]) => validateEnvVariableValue(name, value));
  return toDockerEnvPassthrough(environment || {}, { flag: '-e', description: 'Environment variable' });
};

/**
 * Names the Docker command without repeating its arguments, so that neither Stacktape's own logs nor the errors Execa
 * builds out of the argument list echo an image reference, a path, a `--cache-to` target or a `--docker-args` value
 * back to the user. Configured secrets no longer reach the argument list at all; this keeps the rest of it quiet too.
 */
const describeDockerCommand = (commands: string[]) => {
  const subcommand: string[] = [];
  for (const token of commands) {
    if (token.startsWith('-') || subcommand.length === 2) {
      break;
    }
    subcommand.push(token);
  }
  const omitted = commands.length > subcommand.length ? '[arguments omitted]' : '';
  return ['docker', ...subcommand, omitted].filter(Boolean).join(' ');
};

export const execDocker = (commands: string[], args?: ExecDockerOptions) => {
  const { cwd, skipHandleError, stdinInput, env, redactedValues, timeoutMs } = args || {};
  assertDockerIsInstalled();
  const promise = exec('docker', commands, {
    disableStdout: true,
    disableStderr: true,
    // Stacktape's own variable is applied last: a configured name that would shadow it is rejected by
    // `toDockerEnvPassthrough`, and this makes sure no other caller can turn BuildKit off by accident either.
    env: { ...env, DOCKER_BUILDKIT: '1' },
    cwd: cwd || process.cwd(),
    stdinInput,
    redactedValues,
    safeCommandDescription: describeDockerCommand(commands),
    ...(timeoutMs !== undefined && { rawOptions: { timeout: timeoutMs } })
  }).then((result) => ({ ...result, stdout: capturedOutput(result.stdout), stderr: capturedOutput(result.stderr) }));
  return skipHandleError ? promise : promise.catch(handleDockerError);
};

const listDockerImageReferences = async (): Promise<DockerImageReference[]> => {
  const { stdout } = await execDocker(['image', 'ls', '--format', '{{json .}}']);
  return splitLines(stdout).map((line) => {
    const parsed = JSON.parse(line);
    return { id: parsed.ID, repository: parsed.Repository, tag: parsed.Tag };
  });
};

const inspectDockerImage = async (reference: string): Promise<DockerImageInspectInfo | null> => {
  try {
    const { stdout } = await execDocker(['image', 'inspect', reference], { skipHandleError: true });
    const [image] = parseJsonArray<DockerImageInspectInfo>(stdout);
    return image || null;
  } catch (err) {
    if (isNoSuchImageError(err)) {
      return null;
    }
    handleDockerError(err as Error);
    return null;
  }
};

const resolveImageReference = async (tag: string) => {
  const references = await listDockerImageReferences();
  const match = references.find((ref) => ref.repository === tag || (ref.tag && `${ref.repository}:${ref.tag}` === tag));
  if (!match) {
    return null;
  }
  if (match.tag && match.tag !== '<none>' && match.repository && match.repository !== '<none>') {
    return `${match.repository}:${match.tag}`;
  }
  return match.id;
};

export const getDockerImageDetails = async (tag: string) => {
  const normalizedTag = tag.trim();
  let image = await inspectDockerImage(normalizedTag);
  if (!image) {
    const fallbackReference = await resolveImageReference(normalizedTag);
    if (!fallbackReference) {
      throw new CliError({
        category: 'DOCKER',
        code: 'DOCKER_IMAGE_NOT_FOUND',
        message: `Docker image \`${tag}\` was not found.`
      });
    }
    image = await inspectDockerImage(fallbackReference);
  }
  if (!image) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_IMAGE_NOT_FOUND',
      message: `Docker image \`${tag}\` was not found.`
    });
  }
  return {
    size: getByteSize(image.Size, 'MB', 2),
    id: image.Id,
    created: toUnixSeconds(image.Created)
  };
};

export const checkDockerImageExists = async (imageTag: string): Promise<boolean> => {
  const image = await inspectDockerImage(imageTag);
  return image !== null;
};

export const getDockerHostAddress = async (): Promise<'127.0.0.1' | 'host.docker.internal'> => {
  if (process.platform !== 'linux') return 'host.docker.internal';
  const { stdout } = await execDocker(['info', '--format', '{{.OperatingSystem}}']);
  // WSL runs Linux executables, but Docker Desktop's host network belongs to its separate VM.
  return stdout.trim() === 'Docker Desktop' ? 'host.docker.internal' : '127.0.0.1';
};

/**
 * Whether `dockerRun` puts containers on the host network. Native Linux Docker does, so containers reach the tunnels and
 * local databases bound to the host's 127.0.0.1. The host network has no port mappings: a container listens on host
 * ports directly.
 */
export const dockerRunUsesHostNetwork = async () => (await getDockerHostAddress()) === '127.0.0.1';

const inspectContainers = async (containerIds: string[]): Promise<DockerContainerInspectInfo[]> => {
  if (!containerIds.length) {
    return [];
  }
  const { stdout } = await execDocker(['container', 'inspect', ...containerIds]);
  return parseJsonArray<DockerContainerInspectInfo>(stdout);
};

const inspectContainer = async (containerName: string): Promise<DockerContainerInspectInfo | null> => {
  try {
    const { stdout } = await execDocker(['container', 'inspect', containerName], { skipHandleError: true });
    const [container] = parseJsonArray<DockerContainerInspectInfo>(stdout);
    return container || null;
  } catch (err) {
    if (isNoSuchContainerError(err)) {
      return null;
    }
    handleDockerError(err as Error);
    return null;
  }
};

const buildContainerCommand = (inspectInfo: DockerContainerInspectInfo) => {
  if (inspectInfo.Config?.Cmd?.length) {
    return inspectInfo.Config.Cmd.join(' ');
  }
  const args = inspectInfo.Args?.join(' ') || '';
  return [inspectInfo.Path, args].filter(Boolean).join(' ').trim();
};

const buildContainerStatus = (inspectInfo: DockerContainerInspectInfo) => {
  const state = inspectInfo.State;
  if (!state) {
    return '';
  }
  if (state.Status === 'running' && state.StartedAt) {
    const startedAt = Date.parse(state.StartedAt);
    if (!Number.isNaN(startedAt)) {
      return `Up ${formatDuration(Date.now() - startedAt)}`;
    }
  }
  if (state.Status === 'exited' && state.FinishedAt && typeof state.ExitCode === 'number') {
    const finishedAt = Date.parse(state.FinishedAt);
    if (!Number.isNaN(finishedAt)) {
      return `Exited (${state.ExitCode}) ${new Date(finishedAt).toISOString()}`;
    }
  }
  return state.Status || '';
};

const buildContainerNames = (inspectInfo: DockerContainerInspectInfo) => {
  const names: string[] = [];
  if (inspectInfo.Name) {
    names.push(inspectInfo.Name.replace(/^\//, ''));
  }
  if (Array.isArray(inspectInfo.Names)) {
    names.push(...inspectInfo.Names.map((name) => name.replace(/^\//, '')));
  }
  return [...new Set(names)].filter(Boolean);
};

const buildContainerPortsFromInspect = (inspectInfo: DockerContainerInspectInfo): DockerPort[] => {
  const ports: DockerPort[] = [];
  const portMap = inspectInfo.NetworkSettings?.Ports || {};
  Object.entries(portMap).forEach(([key, bindings]) => {
    const [privatePortRaw, type] = key.split('/');
    const privatePort = Number(privatePortRaw);
    if (!bindings || !bindings.length) {
      ports.push({
        IP: '',
        PrivatePort: privatePort,
        PublicPort: privatePort,
        Type: type
      });
      return;
    }
    bindings.forEach((binding) => {
      ports.push({
        IP: binding.HostIp || '',
        PrivatePort: privatePort,
        PublicPort: binding.HostPort ? Number(binding.HostPort) : privatePort,
        Type: type
      });
    });
  });
  return ports;
};

const toContainerInfo = (inspectInfo: DockerContainerInspectInfo): DockerContainerInfo => {
  return {
    Id: inspectInfo.Id || '',
    Names: buildContainerNames(inspectInfo),
    Image: inspectInfo.Config?.Image || inspectInfo.Image || '',
    ImageID: inspectInfo.Image || '',
    Command: buildContainerCommand(inspectInfo),
    Created: toUnixSeconds(inspectInfo.Created),
    Ports: buildContainerPortsFromInspect(inspectInfo),
    Labels: inspectInfo.Config?.Labels || {},
    State: inspectInfo.State?.Status || '',
    Status: buildContainerStatus(inspectInfo),
    HostConfig: {
      NetworkMode: inspectInfo.HostConfig?.NetworkMode || ''
    },
    NetworkSettings: {
      Networks: inspectInfo.NetworkSettings?.Networks || {}
    },
    Mounts: (inspectInfo.Mounts || []).map((mount) => ({
      Name: mount.Name,
      Type: mount.Type,
      Source: mount.Source,
      Destination: mount.Destination,
      Driver: mount.Driver,
      Mode: mount.Mode,
      RW: mount.RW,
      Propagation: mount.Propagation
    }))
  };
};

export const inspectDockerContainer = async (containerName: string): Promise<DockerContainerInspectInfo> => {
  const container = await inspectContainer(containerName);
  return container || {};
};

export const listDockerContainers = async (): Promise<DockerContainerInfo[]> => {
  const { stdout } = await execDocker(['container', 'ls', '-q']);
  const containerIds = splitLines(stdout);
  if (!containerIds.length) {
    return [];
  }
  const inspectInfos = await inspectContainers(containerIds);
  return inspectInfos.map(toContainerInfo);
};

export const stopDockerContainer = async (containerName: string, waitTime: number) => {
  await execDocker(['container', 'stop', '--time', `${waitTime}`, containerName]);
};

export const dockerLogin = async ({
  user,
  password,
  proxyEndpoint
}: {
  user: string;
  password: string;
  proxyEndpoint: string;
}) => {
  // Security boundary. `password` is a live ECR authorization token, and `-p/--password` would make it a command-line
  // argument: visible in `ps`, and — because Execa builds its error message, `command` and stack from the argument
  // list — repeated in every error the CLI throws, prints and writes to its JSONL result when Docker is missing or
  // the login fails. `--password-stdin` is therefore mandatory: the token goes to Docker on the child's standard
  // input and never becomes part of any string that describes the command. `redactedValues` is the second line of
  // defence, for a `docker` on PATH that echoes back what it was given on standard input: `execDocker` never pipes
  // the child's output to the console or the JSONL log, but Execa still folds it into the rejection it builds.
  //
  // Success is decided by Docker's exit status alone. A successful `--password-stdin` login routinely writes to
  // stderr — "WARNING! Your password will be stored unencrypted in ..." on a machine with no credential helper — and
  // treating that as a failure would break login on exactly those machines.
  await execDocker(['login', '--username', user, '--password-stdin', proxyEndpoint], {
    stdinInput: password,
    redactedValues: [password],
    skipHandleError: true
  }).catch((err) =>
    // Classifies a missing or stopped Docker first; anything else fails with the registry context and Docker's own
    // stderr, never with the arguments the command was given.
    handleDockerError(err, `Failed to login to AWS container registry. Error message:\n${err.stderr || err.message}`)
  );
};

/**
 * Whether the local image store holds the image for `platform` (any platform when unset). With the classic store a
 * tag holds one platform, so a pull for another architecture replaces it. The containerd store answers `/` for a
 * platform it lacks; a Docker without `inspect --platform` is asked for the image's own platform instead.
 */
export const isDockerImagePresent = async ({
  reference,
  platform
}: {
  reference: string;
  platform: string | undefined;
}): Promise<boolean> => {
  const inspect = async (args: string[]) => {
    const { stdout } = await execDocker(
      ['image', 'inspect', ...args, '--format', '{{.Os}}/{{.Architecture}}', reference],
      {
        skipHandleError: true
      }
    );
    return stdout.trim();
  };
  try {
    if (!platform) return Boolean(await inspect([]));
    const answer = await inspect(['--platform', platform]).catch(() => inspect([]));
    return answer === platform;
  } catch {
    return false;
  }
};

/** Pulls an image into the local image store, for one platform when `platform` is set. */
/**
 * A pulled image's `reference` pinned to the digest it was pulled by, read from the local image store:
 * `name:tag@sha256:...`. Undefined when the image is not local.
 */
export const getLocalImageDigestReference = async (reference: string): Promise<string | undefined> => {
  try {
    const { stdout } = await execDocker(['image', 'inspect', '--format', '{{json .RepoDigests}}', reference], {
      skipHandleError: true
    });
    const lastSlash = reference.lastIndexOf('/');
    const tagSeparator = reference.indexOf(':', lastSlash + 1);
    const repository = tagSeparator === -1 ? reference : reference.slice(0, tagSeparator);
    const repoDigests = (JSON.parse(stdout.trim() || '[]') as string[] | null) ?? [];
    const digest = repoDigests.find((entry) => entry.startsWith(`${repository}@sha256:`))?.split('@')[1];
    return digest ? `${reference}@${digest}` : undefined;
  } catch {
    return undefined;
  }
};

export const pullDockerImage = async ({ reference, platform }: { reference: string; platform: string | undefined }) => {
  await execDocker(['pull', '--quiet', ...(platform ? ['--platform', platform] : []), reference], {
    skipHandleError: true
  });
};

export const tagDockerImage = async (sourceImage: string, newTag: string) => {
  const { stderr } = await execDocker(['tag', sourceImage, newTag]);
  if (stderr) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_IMAGE_TAG_FAILED',
      message: `Failed to tag Docker image.\n${stderr}`
    });
  }
};

export const pushDockerImage = async (tagWithRepositoryUrl: string) => {
  const { stderr } = await execDocker(['push', `${tagWithRepositoryUrl}`]);
  if (stderr) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_IMAGE_PUSH_FAILED',
      message: `Failed to push Docker image \`${tagWithRepositoryUrl}\` to the remote repository.\n${stderr}`
    });
  }
};

/** `hostAddress` publishes the port on one address of this machine only, such as its loopback. */
type PortMapping = { containerPort: number; hostPort: number; protocol?: string; hostAddress?: string };

const getPortsArgs = (ports: PortMapping[]): string[] => {
  return (ports || [])
    .map(({ protocol, containerPort, hostPort, hostAddress }) => [
      '-p',
      `${hostAddress ? `${hostAddress}:` : ''}${hostPort}:${containerPort}/${protocol || 'tcp'}`
    ])
    .flat();
};

export const dockerRun = async ({
  name,
  image,
  entryPoint,
  volumeMapping,
  volumeMounts,
  environment,
  portMappings,
  command,
  transformStderrLine,
  transformStdoutLine,
  transformStderrPut,
  transformStdoutPut,
  args,
  onStart,
  hostNetwork
}: {
  args: StacktapeArgs;
  name: string;
  image: string;
  /** Whether the container shares this machine's network; by default only on native Linux Docker (see below). */
  hostNetwork?: boolean;
  entryPoint?: string[];
  command?: string[];
  volumeMapping?: string;
  volumeMounts?: { hostPath: string; containerPath: string }[];
  portMappings?: PortMapping[];
  environment: Record<string, unknown>;
  transformStderrLine?: StdTransformer | StdTransformer[];
  transformStdoutLine?: StdTransformer | StdTransformer[];
  transformStderrPut?: StdTransformer | StdTransformer[];
  transformStdoutPut?: StdTransformer | StdTransformer[];
  onStart?: (msg: string) => void;
}) => {
  if (command && entryPoint) {
    throw new Error('Only one of command and entryPoint can be specified when running Docker container.');
  }
  assertDockerIsInstalled();
  const containerEnvironment = toContainerEnvironmentPassthrough(environment);
  const dockerArgs = ['--rm', '--name', name];
  let commandToExecute = command;
  if (volumeMapping) {
    dockerArgs.push('-v', volumeMapping);
  }
  if (volumeMounts?.length) {
    for (const { hostPath, containerPath } of volumeMounts) {
      dockerArgs.push('-v', `${toDockerMountPath(hostPath)}:${containerPath}`);
    }
  }
  // we are using host network to allow the container to use bastion tunnels
  // after they implement capability for tunnel to bind to other than 127.0.0.1, we can remove this switch back
  // see here https://github.com/aws/session-manager-plugin/pull/54
  // NOTE: --network host only works properly on Linux. On macOS/Windows, Docker runs in a VM,
  // so host networking only shares the VM's network, not the actual host. Use port mappings instead.
  const useHostNetwork = hostNetwork ?? (await dockerRunUsesHostNetwork());
  if (useHostNetwork) {
    dockerArgs.push('--network', 'host');
  }
  dockerArgs.push(...containerEnvironment.flags);
  if (portMappings && !useHostNetwork) {
    dockerArgs.push(...getPortsArgs(portMappings));
  }
  dockerArgs.push(...getDockerArgsFromCli(args));
  if (entryPoint) {
    const entryPointArr = entryPoint.map((cmd) => cmd.trim());
    const [initialCmd, ...restCommands] = entryPointArr;
    commandToExecute = restCommands;
    dockerArgs.push('--entrypoint', initialCmd);
  }
  dockerArgs.push(image);
  if (commandToExecute) {
    dockerArgs.push(...commandToExecute);
  }
  if (onStart) {
    onStart(`Running container ${name}...`);
  }

  return exec('docker', ['run', ...dockerArgs], {
    transformStderrLine,
    transformStdoutLine,
    transformStderrPut,
    transformStdoutPut,
    // The container's environment — connection strings, resolved secrets — travels here rather than as `-e VAR=value`
    // arguments; `dockerArgs` only names the variables. See `toDockerEnvPassthrough`.
    env: { ...containerEnvironment.env, DOCKER_BUILDKIT: '1' },
    safeCommandDescription: describeDockerCommand(['run', ...dockerArgs])
  });
};

/** The build command up to its own options. Every build loads its image into the local image store. */
const toBuildCommand = ({
  useStacktapeBuilder,
  dockerBuilder
}: {
  useStacktapeBuilder: boolean;
  /**
   * The name of Docker's own builder, for a CI build, which uses a cache from the registry. It is named because a
   * pipeline may have selected another one, as `docker/setup-buildx-action` does.
   */
  dockerBuilder: string | undefined;
}) => {
  if (useStacktapeBuilder) return ['buildx', 'build', '--builder', STACKTAPE_BUILDER_NAME, '--load'];
  // `docker build` of a Docker client before version 23, which a CI machine may have, knows no `--load` or `--cache-to`.
  // Docker's own builder uses a base image from the local image store however old it is, and nothing refreshed it before
  // a CI build. Stacktape's builder always asks the registry.
  return dockerBuilder ? ['buildx', 'build', '--builder', dockerBuilder, '--load', '--pull'] : ['build', '--load'];
};

const toCacheFlags = ({
  cacheFromRef,
  cacheToRef,
  imageCache
}: {
  cacheFromRef: string | undefined;
  cacheToRef: string | undefined;
  imageCache: ImageCache | undefined;
}) => [
  ...(cacheFromRef ? ['--cache-from', `type=registry,ref=${cacheFromRef}`] : []),
  ...(cacheToRef ? ['--cache-to', `type=registry,ref=${cacheToRef},image-manifest=true,mode=max`] : []),
  ...(imageCache?.previousImage ? ['--cache-from', `type=registry,ref=${imageCache.previousImage}`] : []),
  ...(imageCache ? ['--cache-to', 'type=inline'] : [])
];

/**
 * Whether a build failed because BuildKit could not read a layer of the previous image. BuildKit takes the image's
 * manifest as proof that a layer exists and downloads the layer only when a later step needs it, so a layer the registry
 * then refuses fails the build instead of counting as not cached. A command of the build that fails is never one of
 * these errors, whatever it printed.
 */
const isPreviousImageUnreadable = (error: unknown, previousImage: string) => {
  if (!(error instanceof CliError) || error.code !== 'DOCKER_COMMAND_FAILED') return false;
  const solveError = error.message.split('failed to solve').slice(1).join(' ');
  if (/did not complete successfully|executor failed running|dockerfile parse error/i.test(solveError)) return false;
  if (!/httpReadSeeker|could not fetch content|failed to extract layer|\/blobs\/sha256:/.test(solveError)) return false;
  // Another registry or repository in the error belongs to an image the build itself starts from.
  const [registry, ...repository] = previousImage.replace(/(@[^/]+|:[^/:]+)$/, '').split('/');
  const named = [...solveError.matchAll(/https?:\/\/([^/\s"]+)\/v2\/([^\s"]+?)\/(?:blobs|manifests)\//g)];
  return named.every(([, host, path]) => host === registry && path === repository.join('/'));
};

export const buildDockerImage = async ({
  buildContextPath,
  buildArgs,
  imageTag,
  dockerfilePath,
  dockerBuildOutputArchitecture,
  cacheFromRef,
  cacheToRef,
  imageCache,
  secrets,
  builderImages
}: {
  buildContextPath: string;
  dockerfilePath?: string;
  imageTag: string;
  buildArgs?: Record<string, string>;
  dockerBuildOutputArchitecture?: DockerBuildOutputArchitecture;
  /** ECR image ref for pulling cache layers, e.g. "123456.dkr.ecr.us-east-1.amazonaws.com/repo:workload-cache" */
  cacheFromRef?: string;
  /** ECR image ref for pushing cache layers */
  cacheToRef?: string;
  imageCache?: ImageCache;
  /** BuildKit secrets by id; see `toBuildSecretsPassthrough`. */
  secrets?: Record<string, string>;
  /** The build's own frontend, such as Railpack's; see `needsStacktapeBuilder`. */
  builderImages?: string[];
}) => {
  const start = Date.now();
  const contextPath = buildContextPath
    ? isAbsolute(buildContextPath)
      ? buildContextPath
      : join(process.cwd(), buildContextPath)
    : process.cwd();

  const usesRegistryCache = Boolean(cacheFromRef || cacheToRef);
  const isCiBuild = usesRegistryCache || Boolean(imageCache);
  const dockerBuilder = isCiBuild ? (await getDockerEngine())?.builder : undefined;
  const useStacktapeBuilder =
    (isCiBuild && !dockerBuilder) || (await needsStacktapeBuilder({ builderImages, registryCache: usesRegistryCache }));
  if (useStacktapeBuilder) await ensureStacktapeBuilder();

  // Only the names go on the command line; Docker reads the values out of its own environment. See
  // `toDockerEnvPassthrough`.
  const buildArgsPassthrough = toBuildArgsPassthrough(buildArgs);
  const secretsPassthrough = toBuildSecretsPassthrough(secrets || {});
  // Both travel through one environment; a secret must never take over a build argument (`BUILDKIT_SYNTAX` selects
  // the frontend), so a shared name is an error rather than a silent override.
  const collidingName = Object.keys(secretsPassthrough.env).find((name) => name in buildArgsPassthrough.env);
  if (collidingName !== undefined) {
    throw new CliError({
      category: 'CONFIG',
      code: 'CONFIG_DOCKER_SECRET_NAME_COLLIDES',
      message: `Build secret "${collidingName}" has the same name as a build argument of this image build.`,
      hints: 'Rename the build variable; names Docker itself reads, such as BUILDKIT_SYNTAX, cannot be build secrets.'
    });
  }

  // The build writes the ID of the image it produced here. The tag alone can still name an older image: a builder
  // that keeps its result in its own cache (a `docker-container` builder selected with `BUILDX_BUILDER`, say) leaves
  // the tag where it was, and another build with the same tag can move it before this image is pushed.
  const iidDirectory = await mkdtemp(join(tmpdir(), 'stp-image-id-'));
  const iidFilePath = join(iidDirectory, 'id');
  const toCommand = (reusesPreviousImage: boolean) => [
    ...toBuildCommand({ useStacktapeBuilder, dockerBuilder }),
    // Docker may have kept records of the layers it could not read.
    ...(reusesPreviousImage ? [] : ['--no-cache']),
    '--iidfile',
    iidFilePath,
    ...(dockerBuildOutputArchitecture ? ['--platform', dockerBuildOutputArchitecture] : []),
    '-t',
    imageTag,
    ...toCacheFlags({
      cacheFromRef,
      cacheToRef,
      imageCache: reusesPreviousImage ? imageCache : { previousImage: undefined }
    }),
    // A generated build file may live on another Windows drive than the context; `relative` is absolute then.
    ...(dockerfilePath
      ? ['-f', isAbsolute(dockerfilePath) ? dockerfilePath : join(buildContextPath, dockerfilePath)]
      : []),
    ...buildArgsPassthrough.flags,
    ...secretsPassthrough.flags,
    contextPath
  ];

  let stderr: string | undefined;
  let imageId = '';
  const build = (reusesPreviousImage: boolean) =>
    execDocker(toCommand(reusesPreviousImage), {
      env: {
        // With the containerd image store, a build also stores a provenance attestation, and the image becomes an
        // index of two manifests. Nothing that runs the image reads it, and pushing it costs about 0.3 s per image.
        BUILDX_NO_DEFAULT_ATTESTATIONS: '1',
        ...secretsPassthrough.env,
        ...buildArgsPassthrough.env
      },
      // A failing install or build step can echo a secret; the rejection this call turns into a CliError must not.
      redactedValues: Object.values(secretsPassthrough.env)
    });
  try {
    ({ stderr } = await build(true).catch((error: unknown) => {
      if (!imageCache?.previousImage || !isPreviousImageUnreadable(error, imageCache.previousImage)) throw error;
      return build(false);
    }));
    imageId = (await readFile(iidFilePath, 'utf8').catch(() => '')).trim();
  } catch (err) {
    handleDockerError(err, `Error building docker image ${imageTag}:\n${err.message}`);
  } finally {
    await rm(iidDirectory, { recursive: true, force: true });
  }
  if (!imageId) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_IMAGE_NOT_LOADED',
      message: `Docker built image ${imageTag} but did not report it in the local image store.`,
      hints:
        'Use a Docker builder that can load images into the local image store, for example by unsetting BUILDX_BUILDER.'
    });
  }
  const imageDetails = await getDockerImageDetails(imageId);
  // A successful build step can echo a secret too; the captured output travels into packaging details and logs.
  return {
    ...imageDetails,
    dockerOutput: redactValues(stderr, Object.values(secretsPassthrough.env)),
    duration: Date.now() - start
  };
};

/** Replaces every occurrence of each value with a placeholder; empty values are ignored. */
export const redactValues = <T extends string | undefined>(text: T, values: string[]): T => {
  if (text === undefined) return text;
  return values.filter(Boolean).reduce<string>((result, value) => result.split(value).join('[redacted]'), text) as T;
};

export const getDockerBuildxSupportedPlatforms = async (): Promise<string[]> => {
  const { stdout } = await execDocker(['buildx', 'inspect', '--bootstrap']);

  // Parse the output to find the Platforms line
  const lines = stdout.split('\n');
  const platformsLine = lines.find((line) => line.trim().startsWith('Platforms:'));

  if (!platformsLine) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_BUILDX_PLATFORMS_MISSING',
      message: 'Unable to find supported platforms in docker buildx inspect output'
    });
  }

  // Extract platforms from the line (format: "Platforms: linux/amd64, linux/arm64, ...")
  const platformsText = platformsLine.split('Platforms:')[1]?.trim();
  if (!platformsText) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_BUILDX_PLATFORMS_INVALID',
      message: 'Unable to parse supported platforms from docker buildx inspect output'
    });
  }

  // Split by comma and clean up whitespace
  const platforms = platformsText
    .split(',')
    .map((platform) => platform.trim())
    .filter(Boolean);

  return platforms;
};

/**
 * How long `isDockerRunning` waits for `docker info`. A stuck daemon, or Docker Desktop that never finishes starting,
 * would otherwise hold packaging forever; past this bound Docker counts as not running.
 */
const DOCKER_PROBE_TIMEOUT_MS = 10_000;

export const isDockerRunning = async (): Promise<boolean> => {
  try {
    await execDocker(['info'], { timeoutMs: DOCKER_PROBE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
};

/** The daemon and buildx state a probe answered for; a process that switches either asks again. */
const dockerEndpointKey = () =>
  [process.env.DOCKER_HOST, process.env.DOCKER_CONTEXT, process.env.BUILDX_CONFIG]
    .map((value) => value ?? '')
    .join('|');

/** Asks Docker once per endpoint; `undefined` when it gave no answer. */
const askDockerOnce = <Answer>(command: string[], parse: (stdout: string) => Answer) => {
  const answers = new Map<string, Promise<Answer | undefined>>();
  return () => {
    const key = dockerEndpointKey();
    let answer = answers.get(key);
    if (answer === undefined) {
      answer = execDocker(command, { timeoutMs: 10_000 }).then(
        ({ stdout }) => parse(stdout),
        () => {
          // A Docker that is still starting is asked again by the next build.
          answers.delete(key);
          return undefined;
        }
      );
      answers.set(key, answer);
    }
    return answer;
  };
};

/** A version as `major.minor` in one comparable number; 0 for one that is not a release, such as `dev`. */
const toComparableVersion = (match: RegExpExecArray | null) => (match ? Number(match[1]) * 1000 + Number(match[2]) : 0);

/**
 * Docker's release, the name of its own builder, which is the name of the Docker context, and whether it keeps images in
 * containerd. That store is the default for new installs from Docker
 * Engine 29 and Docker Desktop 4.34; upgraded installs and GitHub's hosted runners keep the classic store.
 */
const getDockerEngine = askDockerOnce(
  ['info', '--format', '{{json .ServerVersion}} {{json .ClientInfo.Context}} {{json .DriverStatus}}'],
  (stdout) => ({
    version: toComparableVersion(/^"(\d+)\.(\d+)/.exec(stdout.trim())),
    builder: /^"\d[^"]*" "([^"]+)"/.exec(stdout.trim())?.[1],
    containerdImageStore: stdout.includes('io.containerd.snapshotter')
  })
);

const getBuildxVersion = askDockerOnce(['buildx', 'version'], (stdout) =>
  toComparableVersion(/buildx v?(\d+)\.(\d+)/.exec(stdout))
);

/**
 * Whether Docker's default builder reads a customer's Dockerfile as Stacktape's own builder does. A Dockerfile without
 * a `syntax` line is read by the parser built into the builder. Stacktape's builder is always a current BuildKit;
 * Docker's is as old as the engine. 29.1 is the first with every flag of the current syntax (`COPY --parents` was the
 * last); 28, which GitHub's runners have, also lacks `COPY --exclude`, and 20.10 lacks `COPY --link` and heredocs.
 */
export const defaultBuilderReadsCurrentDockerfiles = async () => ((await getDockerEngine())?.version ?? 0) >= 29_001;

/** Whether Docker's default builder can export a registry cache. Before 0.10, buildx may refuse it on any store. */
const defaultBuilderExportsRegistryCache = async () =>
  (await getDockerEngine())?.containerdImageStore === true &&
  (await defaultBuilderReadsCurrentDockerfiles()) &&
  ((await getBuildxVersion()) ?? 0) >= 10;

/**
 * Whether a build has to run on Stacktape's docker-container builder. On the classic image store, Docker's default
 * builder cannot export a registry cache, and it refuses BuildKit's merge operation, which a build with its own frontend
 * (Railpack's) uses: "requested experimental feature mergeop has been disabled on the build server". On the containerd
 * store it does both, and saves starting the other builder and copying the image out of it. Stacktape's builder cannot
 * read the local image store, so the caller should not prepare base images there.
 *
 * A registry cache takes Stacktape's builder, which always supports it, unless Docker and buildx are known to. When
 * Docker does not say which store it has, any other build stays on the default builder and reports Docker's own error.
 */
export const needsStacktapeBuilder = async ({
  builderImages,
  registryCache = false
}: {
  builderImages?: string[] | undefined;
  /** The build imports or exports a cache in a registry. */
  registryCache?: boolean;
}) => {
  if (registryCache) return !(await defaultBuilderExportsRegistryCache());
  return Boolean(builderImages?.length) && (await getDockerEngine())?.containerdImageStore === false;
};

const stacktapeBuilders = new Map<string, Promise<void>>();

/** Ensures Stacktape's buildx builder exists and uses the docker-container driver, once per endpoint. */
export const ensureStacktapeBuilder = () => {
  const key = dockerEndpointKey();
  const existing = stacktapeBuilders.get(key);
  if (existing !== undefined) return existing;
  const ensured = (async () => {
    const driverOf = async () => {
      try {
        const { stdout } = await execDocker(['buildx', 'inspect', STACKTAPE_BUILDER_NAME], { skipHandleError: true });
        return /^Driver:\s*(\S+)/m.exec(stdout)?.[1] ?? 'unknown';
      } catch {
        return undefined;
      }
    };
    const driver = await driverOf();
    if (driver === 'docker-container') return;
    // A builder of that name with another driver would build with the default builder's limits again.
    if (driver !== undefined) {
      await execDocker(['buildx', 'rm', STACKTAPE_BUILDER_NAME], { skipHandleError: true }).catch(() => {});
    }
    try {
      await execDocker(['buildx', 'create', '--name', STACKTAPE_BUILDER_NAME, '--driver', 'docker-container'], {
        skipHandleError: true
      });
    } catch (error) {
      if (isDockerNotInstalledError(error) || isDockerNotRunningError(error)) handleDockerError(error);
      // Another Stacktape process may have created it meanwhile.
      if ((await driverOf()) === 'docker-container') return;
      throw new CliError({
        category: 'DOCKER',
        code: 'DOCKER_BUILDER_UNAVAILABLE',
        message: `Could not create the Docker buildx builder "${STACKTAPE_BUILDER_NAME}" (docker-container driver): ${
          error instanceof Error ? error.message : String(error)
        }`,
        hints: [
          "Stacktape needs it for registry-cached builds, and for Railpack builds on Docker's classic image store.",
          'Install Docker Buildx, or turn on the containerd image store: https://docs.docker.com/engine/storage/containerd/'
        ]
      });
    }
  })();
  stacktapeBuilders.set(key, ensured);
  ensured.catch(() => stacktapeBuilders.delete(key));
  return ensured;
};

/**
 * The emulator installer runs as a privileged container, so it is pinned rather than taken from a mutable tag. This is
 * the multi-platform image index of `tonistiigi/binfmt:latest` built on 2026-06-05, with images for linux/amd64,
 * linux/arm64 and six other platforms.
 */
const BINFMT_INSTALLER_IMAGE =
  'tonistiigi/binfmt@sha256:400a4873b838d1b89194d982c45e5fb3cda4593fbfd7e08a02e76b03b21166f0';

export const installDockerPlatforms = async (platforms: string[]): Promise<void> => {
  if (!platforms.length) {
    return;
  }

  const platformsArg = platforms.join(',');
  const { stderr, exitCode } = await execDocker([
    'run',
    '--rm',
    '--privileged',
    BINFMT_INSTALLER_IMAGE,
    '--install',
    platformsArg
  ]);

  if (exitCode !== 0) {
    throw new CliError({
      category: 'DOCKER',
      code: 'DOCKER_PLATFORM_INSTALL_FAILED',
      message: `Failed to install Docker platforms \`${platformsArg}\`.\n${stderr}`
    });
  }
};
