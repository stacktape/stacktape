#!/usr/bin/env node

/**
 * Stacktape CLI launcher
 * Downloads and caches the platform-specific binary on first run
 */

const { spawnSync, execSync } = require('node:child_process');
const { createHash, timingSafeEqual } = require('node:crypto');
const {
  createReadStream,
  createWriteStream,
  existsSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  accessSync,
  constants,
  readFileSync,
  writeFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync
} = require('node:fs');
const { get: httpsGet } = require('node:https');
const { platform, arch, homedir } = require('node:os');
const { dirname, join } = require('node:path');
const { pipeline } = require('node:stream/promises');
const { createGunzip, createZstdDecompress } = require('node:zlib');

const PACKAGE_VERSION = require('../package.json').version;

const GITHUB_REPO = 'stacktape/stacktape';
const RELEASE_CHECKSUMS_FILE_NAME = 'SHA256SUMS';

const PLATFORM_MAP = {
  'win32-x64': { fileName: 'windows.zip', extract: extractZip },
  'win32-arm64': { fileName: 'windows-arm.zip', extract: extractZip },
  'linux-x64': { fileName: 'linux.tar.gz', extract: extractTar },
  'linux-arm64': { fileName: 'linux-arm.tar.gz', extract: extractTar },
  'darwin-x64': { fileName: 'macos.tar.gz', extract: extractTar },
  'darwin-arm64': { fileName: 'macos-arm.tar.gz', extract: extractTar },
  'linux-x64-musl': { fileName: 'alpine.tar.gz', extract: extractTar }
};

// Every release also publishes the same files compressed with zstd, about a fifth smaller. Node 22.15 and later
// decompress it.
const getArchive = (platformKey) => {
  const archive = PLATFORM_MAP[platformKey];
  return createZstdDecompress
    ? { fileName: archive.fileName.replace(/\.(tar\.gz|zip)$/, '.tar.zst'), extract: extractTar }
    : archive;
};

const REQUIRED_HELPER_LAMBDA_PREFIXES = [
  'stacktapeServiceLambda',
  'cdnOriginRequestLambda',
  'cdnOriginResponseLambda',
  'batchJobTriggerLambda'
];

const INSTALL_MARKER_FILE_NAME = '.stacktape-install.json';
const INSTALL_LOCK_DIR_SUFFIX = '.stacktape-install.lock';
const LOCK_WAIT_TIMEOUT_MS = 120000;
const STALE_LOCK_TIMEOUT_MS = 300000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 60000;
const MAX_REDIRECTS = 10;

// ANSI color codes
const colors = {
  reset: '\x1B[0m',
  dim: '\x1B[2m',
  green: '\x1B[32m',
  cyan: '\x1B[36m',
  red: '\x1B[31m',
  bold: '\x1B[1m'
};

const isTTY = process.stdout.isTTY;

// `stacktape mcp` speaks the MCP protocol on stdout, so the first run after an install or upgrade must keep the
// launcher's own messages off that stream.
const isMcpServer = process.argv[2] === 'mcp';
const info = (message) => (isMcpServer ? console.error(message) : console.info(message));

const printLogo = () => {
  const { dim, green, reset, bold } = colors;
  info(`
${dim}     _____ _             _    _                    ${reset}
${dim}    / ____| |           | |  | |                   ${reset}
${green}   | (___ | |_ __ _  ___| | _| |_ __ _ _ __   ___  ${reset}
${green}    \\___ \\| __/ _\` |/ __| |/ / __/ _\` | '_ \\ / _ \\ ${reset}
${green}    ____) | || (_| | (__|   <| || (_| | |_) |  __/ ${reset}
${green}   |_____/ \\__\\__,_|\\___|_|\\_\\\\__\\__,_| .__/ \\___| ${reset}
${green}                                      | |          ${reset}
${green}                                      |_|          ${reset}

${bold}${green}Stacktape ${PACKAGE_VERSION} installed.${reset}

${dim}To get started, run:${reset}

  stacktape init

${dim}For more information visit ${reset}https://docs.stacktape.com
`);
};

const printProgress = (downloaded, total) => {
  if (!isTTY || isMcpServer) return;

  const width = 40;
  const percent = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
  const filled = Math.round((percent / 100) * width);
  const empty = width - filled;

  const bar = `${'#'.repeat(filled)}${'-'.repeat(empty)}`;
  process.stdout.write(`\r${colors.cyan}${bar} ${percent}%${colors.reset}`);
};

function detectPlatform() {
  const currentPlatform = platform();
  const currentArch = arch();

  // Detect Alpine Linux (uses musl instead of glibc)
  if (currentPlatform === 'linux' && currentArch === 'x64') {
    try {
      const ldd = execSync('ldd --version 2>&1 || true', { encoding: 'utf8' });
      if (ldd.includes('musl')) {
        return 'linux-x64-musl';
      }
    } catch {
      // If ldd fails, assume glibc
    }
  }

  const platformKey = `${currentPlatform}-${currentArch}`;

  if (!PLATFORM_MAP[platformKey]) {
    console.error(`${colors.red}${currentPlatform}-${currentArch} isn't supported.${colors.reset}`);
    console.error('Supported platforms:');
    Object.keys(PLATFORM_MAP).forEach((key) => {
      console.error(`  - ${key}`);
    });
    process.exit(1);
  }

  return platformKey;
}

/** Requests `url`. A connection that sends nothing for a minute fails, before and during the response. */
const requestUrl = (url) =>
  new Promise((resolve, reject) => {
    const request = httpsGet(url, { timeout: DOWNLOAD_IDLE_TIMEOUT_MS }, resolve);
    request.on('timeout', () => request.destroy(new Error('The download from GitHub stopped. Run the command again.')));
    request.on('error', reject);
  });

async function downloadFile(url, destPath, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      let response = await requestUrl(url);
      for (let redirects = 0; response.statusCode === 301 || response.statusCode === 302; redirects++) {
        response.resume();
        if (redirects === MAX_REDIRECTS) {
          throw new Error('The download from GitHub was redirected too many times. Run the command again.');
        }
        response = await requestUrl(response.headers.location);
      }
      if (response.statusCode !== 200) {
        response.resume();
        throw new Error(`The download from GitHub returned HTTP ${response.statusCode}. Run the command again.`);
      }

      const totalBytes = Number.parseInt(response.headers['content-length'], 10) || 0;
      let downloadedBytes = 0;
      response.on('data', (chunk) => {
        downloadedBytes += chunk.length;
        printProgress(downloadedBytes, totalBytes);
      });
      // Fails when the connection closes before the end of the response.
      await pipeline(response, createWriteStream(destPath));
      if (isTTY && !isMcpServer) process.stdout.write('\n');
      return;
    } catch (error) {
      if (i === retries - 1) {
        throw error;
      }
      info(`\n${colors.dim}Retrying download (${i + 1}/${retries})...${colors.reset}`);
    }
  }
}

function parseChecksumManifest(content) {
  const checksums = new Map();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([a-f0-9]{64})\s{2}([^\s/\\]+)$/.exec(line);
    if (!match) {
      throw new Error(`Invalid release checksum line: ${rawLine}`);
    }
    const [, checksum, fileName] = match;
    if (checksums.has(fileName)) {
      throw new Error(`Duplicate release checksum entry: ${fileName}`);
    }
    checksums.set(fileName, checksum);
  }
  return checksums;
}

async function calculateFileSha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

/** The manifest ships through npm and independently binds the GitHub archive bytes to this package version. */
function readChecksumManifest(manifestPath) {
  if (!existsSync(manifestPath)) {
    throw new Error(`The Stacktape package is missing ${RELEASE_CHECKSUMS_FILE_NAME}, so nothing was installed.`);
  }
  return parseChecksumManifest(readFileSync(manifestPath, 'utf8'));
}

class ChecksumMismatchError extends Error {}

async function verifyFileChecksum({ filePath, fileName, manifestPath }) {
  const expected = readChecksumManifest(manifestPath).get(fileName);
  if (!expected) {
    throw new Error(`${RELEASE_CHECKSUMS_FILE_NAME} has no checksum for ${fileName}, so nothing was installed.`);
  }
  const actual = await calculateFileSha256(filePath);
  const expectedBytes = Buffer.from(expected, 'hex');
  const actualBytes = Buffer.from(actual, 'hex');
  if (expectedBytes.length !== actualBytes.length || !timingSafeEqual(expectedBytes, actualBytes)) {
    throw new ChecksumMismatchError(
      `${fileName} didn't match its checksum, so nothing was installed. Run the command again.`
    );
  }
}

/**
 * `tar` can decompress the file itself, but in 16 KB pieces, each of which it writes separately. Large pieces make
 * unpacking two to three times faster. `strict` turns a file that can't be written, for example on a full disk, into
 * an error; otherwise `tar` skips it.
 *
 * @param {string} archivePath
 * @param {string} destDir
 */
async function extractTar(archivePath, destDir) {
  const tar = require('tar');
  const chunkSize = 1024 * 1024;
  await pipeline(
    createReadStream(archivePath, { highWaterMark: chunkSize }),
    archivePath.endsWith('.zst') ? createZstdDecompress({ chunkSize }) : createGunzip({ chunkSize }),
    tar.x({ cwd: destDir, strict: true })
  );
}

async function extractZip(archivePath, destDir) {
  const AdmZip = require('adm-zip');
  const zip = new AdmZip(archivePath);
  zip.extractAllTo(destDir, true);
}

function setExecutablePermissions(binDir) {
  if (platform() === 'win32') {
    return;
  }

  const executables = [join(binDir, 'stacktape'), join(binDir, 'esbuild', 'exec')];

  for (const exe of executables) {
    if (existsSync(exe)) {
      try {
        chmodSync(exe, 0o755);
      } catch {
        // Ignore chmod errors
      }
    }
  }
}

async function ensureBinary() {
  const platformKey = detectPlatform();
  const manifestPath = join(__dirname, '..', RELEASE_CHECKSUMS_FILE_NAME);
  const version = PACKAGE_VERSION;

  const binaryName = platform() === 'win32' ? 'stacktape.exe' : 'stacktape';

  const localCacheDir = join(__dirname, '..', 'bin');

  let cacheDir;
  try {
    mkdirSync(localCacheDir, { recursive: true });
    accessSync(localCacheDir, constants.W_OK);
    cacheDir = localCacheDir;
  } catch {
    cacheDir = join(homedir(), '.stacktape', 'bin', version);
  }

  const binaryPath = join(cacheDir, binaryName);
  const preserveLauncherScript = cacheDir === localCacheDir;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const lockDirPath = `${cacheDir}${INSTALL_LOCK_DIR_SUFFIX}`;

  const hasAllHelperLambdas = (directory) => {
    const helperLambdasDir = join(directory, 'helper-lambdas');
    if (!existsSync(helperLambdasDir)) {
      return false;
    }

    try {
      const files = readdirSync(helperLambdasDir);
      return REQUIRED_HELPER_LAMBDA_PREFIXES.every((prefix) =>
        files.some((fileName) => fileName.startsWith(`${prefix}-`) && fileName.endsWith('.zip'))
      );
    } catch {
      return false;
    }
  };

  const isCacheValid = () => {
    if (!existsSync(binaryPath)) {
      return false;
    }

    if (!hasAllHelperLambdas(cacheDir)) {
      return false;
    }

    const markerPath = join(cacheDir, INSTALL_MARKER_FILE_NAME);
    if (!existsSync(markerPath)) {
      return false;
    }

    try {
      const parsedMarker = JSON.parse(readFileSync(markerPath, 'utf8'));
      return parsedMarker.version === version && parsedMarker.platformKey === platformKey;
    } catch {
      return false;
    }
  };

  const writeInstallMarker = () => {
    const markerPath = join(cacheDir, INSTALL_MARKER_FILE_NAME);
    writeFileSync(
      markerPath,
      JSON.stringify(
        {
          version,
          platformKey,
          helperLambdas: REQUIRED_HELPER_LAMBDA_PREFIXES,
          installedAt: new Date().toISOString()
        },
        null,
        2
      )
    );
  };

  const removeQuietly = (path) => {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      // A file that is still in use stays. No later step uses it.
    }
  };

  const cleanupExtractedCache = () => {
    if (!existsSync(cacheDir)) {
      return;
    }

    for (const entry of readdirSync(cacheDir)) {
      if (preserveLauncherScript && entry === 'stacktape.js') {
        continue;
      }
      removeQuietly(join(cacheDir, entry));
    }
  };

  const acquireInstallLock = async () => {
    const start = Date.now();
    // ~/.stacktape/bin doesn't exist yet when a read-only package (installed with sudo, or run by `yarn dlx`) first runs.
    mkdirSync(dirname(lockDirPath), { recursive: true });
    while (true) {
      try {
        mkdirSync(lockDirPath);
        return;
      } catch (error) {
        if (error.code !== 'EEXIST') {
          throw error;
        }

        try {
          const lockStats = statSync(lockDirPath);
          const lockAge = Date.now() - lockStats.mtimeMs;
          if (lockAge > STALE_LOCK_TIMEOUT_MS) {
            rmSync(lockDirPath, { recursive: true, force: true });
            continue;
          }
        } catch {
          // Lock directory disappeared between checks
        }

        if (Date.now() - start > LOCK_WAIT_TIMEOUT_MS) {
          throw new Error("Another install didn't finish in time. Run the command again.", { cause: error });
        }

        await sleep(200);
      }
    }
  };

  const releaseInstallLock = () => removeQuietly(lockDirPath);

  /** Downloads, checks and unpacks an archive in a new directory, and puts its files in place once it is complete. */
  const installArchive = async ({ fileName, extract }) => {
    const downloadUrl = `https://github.com/${GITHUB_REPO}/releases/download/${version}/${fileName}`;
    const workDir = mkdtempSync(join(cacheDir, '.install-'));
    const stagingDir = join(workDir, 'files');
    const archivePath = join(workDir, fileName);
    mkdirSync(stagingDir);
    try {
      info(`${colors.dim}Downloading from GitHub releases...${colors.reset}`);
      await downloadFile(downloadUrl, archivePath);
      await verifyFileChecksum({ filePath: archivePath, fileName, manifestPath });

      info(`${colors.dim}Extracting...${colors.reset}`);
      await extract(archivePath, stagingDir);
      if (!existsSync(join(stagingDir, binaryName)) || !hasAllHelperLambdas(stagingDir)) {
        throw new Error('The archive was incomplete. Run the command again.');
      }
      setExecutablePermissions(stagingDir);
      for (const entry of readdirSync(stagingDir)) renameSync(join(stagingDir, entry), join(cacheDir, entry));
    } finally {
      removeQuietly(workDir);
    }
  };

  const installBinary = async () => {
    info(`${colors.dim}Installing Stacktape CLI ${version} for ${platformKey}...${colors.reset}`);

    const checksums = readChecksumManifest(manifestPath);
    mkdirSync(cacheDir, { recursive: true });

    const archive = getArchive(platformKey);
    const fallback = PLATFORM_MAP[platformKey];
    if (archive !== fallback && checksums.has(archive.fileName)) {
      try {
        await installArchive(archive);
      } catch (error) {
        if (error instanceof ChecksumMismatchError) throw error;
        info(
          `${colors.dim}Couldn't use ${archive.fileName} (${error.message}). Trying ${fallback.fileName} instead.${colors.reset}`
        );
        cleanupExtractedCache();
        await installArchive(fallback);
      }
    } else {
      await installArchive(fallback);
    }

    writeInstallMarker();
    // `npx stacktape init` came to run init, so only a bare `stacktape` gets the welcome with its "run: stacktape init".
    if (process.argv.length <= 2) printLogo();

    return binaryPath;
  };

  if (isCacheValid()) {
    return binaryPath;
  }

  await acquireInstallLock();

  try {
    if (isCacheValid()) {
      return binaryPath;
    }

    let lastError;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        cleanupExtractedCache();
        return await installBinary();
      } catch (error) {
        lastError = error;
        cleanupExtractedCache();
        if (error instanceof ChecksumMismatchError) break;
        if (attempt < 2) {
          info(`\n${colors.dim}Retrying install (${attempt + 1}/2)...${colors.reset}`);
        }
      }
    }

    throw lastError;
  } finally {
    releaseInstallLock();
  }
}

function getGlobalBinaryPathIfVersionMatches() {
  const binaryName = platform() === 'win32' ? 'stacktape.exe' : 'stacktape';
  const globalDir = join(homedir(), '.stacktape', 'bin');
  const globalBinaryPath = join(globalDir, binaryName);
  const releaseDataPath = join(globalDir, 'release-data.json');
  const globalHelperLambdasDir = join(globalDir, 'helper-lambdas');

  if (!existsSync(globalBinaryPath) || !existsSync(releaseDataPath)) {
    return null;
  }

  try {
    const { version } = JSON.parse(readFileSync(releaseDataPath, 'utf8'));
    if (version !== PACKAGE_VERSION) {
      return null;
    }

    const files = readdirSync(globalHelperLambdasDir);
    const hasAllHelperLambdas = REQUIRED_HELPER_LAMBDA_PREFIXES.every((prefix) =>
      files.some((fileName) => fileName.startsWith(`${prefix}-`) && fileName.endsWith('.zip'))
    );
    if (!hasAllHelperLambdas) {
      return null;
    }
  } catch {
    return null;
  }

  try {
    accessSync(globalBinaryPath, constants.X_OK);
    return globalBinaryPath;
  } catch {
    return globalBinaryPath;
  }
}

function executeBinary(binaryPath, args) {
  // Ctrl+C reaches the CLI too, which finishes its work and prints its last words before it ends. The launcher waits
  // for that instead of giving the shell its prompt back in the middle of it.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {});

  // `stacktape upgrade` reads where this package is installed from these, not from the binary's own path: the binary
  // may be a native installation of the same version or a copy cached in ~/.stacktape/bin.
  const result = spawnSync(binaryPath, args, {
    stdio: 'inherit',
    env: {
      ...process.env,
      STACKTAPE_LAUNCHER_SCRIPT: process.argv[1] || '',
      STACKTAPE_LAUNCHER_PACKAGE_DIR: join(__dirname, '..')
    }
  });

  if (result.error) {
    throw new Error(`Your system couldn't run ${binaryPath}: ${result.error.message}`);
  }

  if (result.signal) {
    throw new Error(`Stacktape at ${binaryPath} was stopped by signal ${result.signal}.`);
  }

  return typeof result.status === 'number' ? result.status : 1;
}

async function main() {
  try {
    const args = process.argv.slice(2);

    const globalBinaryPath = getGlobalBinaryPathIfVersionMatches();
    if (globalBinaryPath) {
      process.exit(executeBinary(globalBinaryPath, args));
    }

    const binaryPath = await ensureBinary();

    process.exit(executeBinary(binaryPath, args));
  } catch (error) {
    console.error(`${colors.red}Couldn't start Stacktape: ${error.message}${colors.reset}`);
    process.exit(1);
  }
}

if (require.main === module) {
  // `main` reports its own errors and exits; this only catches a failure in that reporting.
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  calculateFileSha256,
  parseChecksumManifest,
  verifyFileChecksum
};
