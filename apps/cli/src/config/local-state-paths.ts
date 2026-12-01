import { join } from 'node:path';
import { getHomeDir } from '@utils/misc';

/**
 * Authoritative paths for hidden state that Stacktape itself writes to the machine running the CLI.
 *
 * Retention is intentionally visible in the API:
 *
 * - User-persistent: CLI defaults, machine identity and authentication state in `persistedStateFile`; native-install
 *   binaries in `nativeInstallBinDirectory`; local development proxy routes, CA and private keys in
 *   `devProxyDirectory`; releases the PyPI package's launcher downloaded in `pythonPackageReleasesDirectory`; downloaded, checksum-verified tool binaries (the scanner with its caches, railpack and
 *   the Session Manager plugin) in `toolsDirectory` (one directory per tool and version, so an upgrade never
 *   overwrites a binary in use; old versions may be deleted);
 *   the last fetched update notice and announcements in `noticesCacheFile`, replaced by a newer fetch and safe to
 *   delete at any time; the last downloaded AWS price snapshot in `priceSnapshotCacheFile`, replaced by a newer
 *   download and safe to delete at any time (the CLI then uses its bundled prices until the next download); the Console hints each project has shown in `consoleHintsFile`, kept until deleted and safe
 *   to delete at any time; the caller identity STS returned for each access key in `awsIdentityCacheFile`, kept a
 *   day and safe to delete at any time; and when each base image of Stacktape's generated Dockerfiles was last
 *   pulled in `baseImagePullsFile`, kept a day and safe to delete at any time.
 * - User-runtime: the session token of each running dev agent in `devAgentTokenFile`, keyed by the agent's port so
 *   any local client that knows the port finds it; the agent removes it on stop and prunes those of dead agents. Why an
 *   agent ended itself, in `devAgentStopReasonFile` by port, so a client finds the reason after the agent is gone; the
 *   next agent that ends itself on that port replaces it, and it is safe to delete at any time.
 * - Project-persistent: local development database contents in `devResourceDataDirectory` (until `dev --freshDb`),
 *   and the password, database and user each such data directory was initialized with in `devResourcePasswordFile`
 *   and `devResourceIdentityFile`.
 * - User-persistent per project stage: the generated password that new local databases of a project's stage get, in
 *   `devStagePasswordFile`, shared by every worktree of the project on this machine. Deleting it only gives the next
 *   new data directory a new password.
 * - Runtime coordination: dev-agent logs and lock files, when the last dev session of each stage ended in
 *   `devSessionEndFile` (replaced by the next session's end), plus dependency-install hashes and locks. Local ports
 *   that running Stacktape processes hold for their SSM port forwards, one file per port in
 *   `localPortReservationDirectory`; the owner deletes its file, and a file whose process has exited is reclaimed.
 * - Invocation-temporary: `invocationDirectory`; normal commands remove it unless temporary files are preserved,
 *   while `package` deliberately leaves its artifacts for the caller.
 * - Operation-temporary: `starterArchiveFile`; its owner removes it after use.
 *
 * This module does not own paths explicitly chosen by the user (`synth` output, stack-info output, `.env`, initialized
 * projects), third-party configuration edited by `mcp-add`, standard AWS files, installed package-manager caches, or
 * the independently shipped native installer scripts.
 * Add new hidden Stacktape state here so its scope and cleanup policy are reviewed instead of being buried at a
 * write call site.
 */
export const localStatePaths = {
  userDataDirectory() {
    return join(getHomeDir(), '.stacktape');
  },
  persistedStateFile() {
    return join(localStatePaths.userDataDirectory(), 'persisted-state.json');
  },
  noticesCacheFile() {
    return join(localStatePaths.userDataDirectory(), 'notices.json');
  },
  /** The last valid price snapshot downloaded for cost estimates. */
  priceSnapshotCacheFile() {
    return join(localStatePaths.userDataDirectory(), 'aws-prices.json.gz');
  },
  /** Which Console hints each project has already shown; deleting it only shows each hint once more. */
  consoleHintsFile() {
    return join(localStatePaths.userDataDirectory(), 'console-hints.json');
  },
  awsIdentityCacheFile() {
    return join(localStatePaths.userDataDirectory(), 'aws-identity-cache.json');
  },
  baseImagePullsFile() {
    return join(localStatePaths.userDataDirectory(), 'base-image-pulls.json');
  },
  nativeInstallBinDirectory() {
    return join(localStatePaths.userDataDirectory(), 'bin');
  },
  /**
   * The releases the `stacktape` PyPI package's launcher downloads, one directory per version. The launcher writes
   * them; the CLI only reads the path to tell that it runs from the Python package. Old versions may be deleted.
   */
  pythonPackageReleasesDirectory() {
    return join(localStatePaths.userDataDirectory(), 'pypi');
  },
  devProxyDirectory() {
    return process.env.STACKTAPE_DEV_PROXY_STATE_DIR || join(localStatePaths.userDataDirectory(), 'dev-proxy');
  },
  toolsDirectory() {
    return process.env.STACKTAPE_TOOLS_DIR || join(localStatePaths.userDataDirectory(), 'tools');
  },
  toolDirectory({ tool, version }: { tool: string; version: string }) {
    return join(localStatePaths.toolsDirectory(), tool, version);
  },
  projectStateDirectory({ workingDirectory }: { workingDirectory: string }) {
    return join(workingDirectory, '.stacktape');
  },
  invocationDirectory({
    commandWorkingDirectory,
    invocationId
  }: {
    commandWorkingDirectory: string;
    invocationId: string;
  }) {
    return join(localStatePaths.projectStateDirectory({ workingDirectory: commandWorkingDirectory }), invocationId);
  },
  devResourceDataDirectory({
    workingDirectory,
    stage,
    resourceName
  }: {
    workingDirectory: string;
    stage: string;
    resourceName: string;
  }) {
    return join(localStatePaths.projectStateDirectory({ workingDirectory }), 'dev-data', stage, resourceName, 'data');
  },
  /** The password a local database's data directory was initialized with; `--freshDb` removes it with its data. */
  devResourcePasswordFile({
    workingDirectory,
    stage,
    resourceName
  }: {
    workingDirectory: string;
    stage: string;
    resourceName: string;
  }) {
    return join(
      localStatePaths.projectStateDirectory({ workingDirectory }),
      'dev-data',
      stage,
      resourceName,
      'password'
    );
  },
  /** The database and user a local database's data directory was initialized with; `--freshDb` removes it too. */
  devResourceIdentityFile({
    workingDirectory,
    stage,
    resourceName
  }: {
    workingDirectory: string;
    stage: string;
    resourceName: string;
  }) {
    return join(
      localStatePaths.projectStateDirectory({ workingDirectory }),
      'dev-data',
      stage,
      resourceName,
      'identity.json'
    );
  },
  /** The generated password new local databases of a project's stage get, shared by the project's worktrees. */
  devStagePasswordFile({
    projectName,
    stage,
    resourceName
  }: {
    projectName: string;
    stage: string;
    resourceName: string;
  }) {
    return join(localStatePaths.userDataDirectory(), 'dev-passwords', projectName, stage, resourceName);
  },
  /** One file per local port a running Stacktape process holds (`reserveLocalPort`); the override isolates tests. */
  localPortReservationDirectory() {
    return process.env.STACKTAPE_PORT_RESERVATION_DIR || join(localStatePaths.userDataDirectory(), 'port-reservations');
  },
  devAgentDirectory({ workingDirectory }: { workingDirectory: string }) {
    return join(localStatePaths.projectStateDirectory({ workingDirectory }), 'dev-agent');
  },
  /** Directory readable only by its user; the override isolates tests from the user's running agents. */
  devAgentTokenDirectory() {
    return process.env.STACKTAPE_DEV_AGENT_TOKEN_DIR || join(localStatePaths.userDataDirectory(), 'dev-agent-tokens');
  },
  /** Session token of the dev agent listening on `port`, readable only by its user. */
  devAgentTokenFile({ port }: { port: number }) {
    return join(localStatePaths.devAgentTokenDirectory(), `${port}.token`);
  },
  /** Why the dev agent on `port` ended itself, for example because another session took its stage over. */
  devAgentStopReasonFile({ port }: { port: number }) {
    return join(localStatePaths.devAgentTokenDirectory(), `${port}.stopped.json`);
  },
  /**
   * The standard output or error of one start (`startId`) of the dev agent daemon on `port`. The daemon writes to these
   * files instead of pipes, so its writes never fail once the process that started it has exited; that process reads
   * them until it is ready. Each start has its own files: a stopping daemon on the same port still appends to its own.
   */
  devAgentDaemonOutputFile({ port, startId, stream }: { port: number; startId: string; stream: 'stdout' | 'stderr' }) {
    return join(localStatePaths.devAgentTokenDirectory(), `${port}.${startId}.daemon-${stream}.log`);
  },
  /** When the last dev session of `stage` in this project directory ended, in AWS time (ms), as plain text. */
  devSessionEndFile({ workingDirectory, stage }: { workingDirectory: string; stage: string }) {
    return join(localStatePaths.devAgentDirectory({ workingDirectory }), `${stage}.session-end`);
  },
  devAgentRegistryDirectory({ workingDirectory }: { workingDirectory: string }) {
    return join(localStatePaths.projectStateDirectory({ workingDirectory }), 'dev-agents');
  },
  dependencyInstallHashFile({ installDirectory }: { installDirectory: string }) {
    return join(installDirectory, 'node_modules', '.stacktape-install-hash');
  },
  dependencyInstallLockFile({ installDirectory }: { installDirectory: string }) {
    return join(installDirectory, '.stacktape-install.lock');
  },
  starterArchiveFile({ targetDirectory, id }: { targetDirectory: string; id: string | number }) {
    return join(targetDirectory, `.stacktape-starter-${id}.zip`);
  }
};
