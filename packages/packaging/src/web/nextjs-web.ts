/* oxlint-disable no-underscore-dangle -- `_nestedResources` is part of the normalized Stacktape resource contract. */
import type {
  ArchiveItem,
  CreatePackagingError,
  ExecuteProcess,
  LoadModuleExport,
  RunDocker,
  PackagingActivity
} from '../runtime-contracts';
import { runPartActivity } from '../runtime-contracts';
import type { NextjsWeb } from '@stacktape/config/nextjs-web';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { dirExists, isFileAccessible } from '../fs/files';
import { hostBuildEnvironment } from '../runtime-helpers';
import { EDGE_LAMBDA_ENV_ASSET_REPLACER_PLACEHOLDER } from './constants';
import { getPassthroughWrapperSource } from './ssr-web-shared';
import { copy, emptyDir, move, outputFile, readFile, readJson, readdir, remove, writeFile } from 'fs-extra';
import kleur from 'kleur';
import { buildUsingCustomArtifact } from '../artifact/custom-artifact';
import type { EnvironmentVar } from '@stacktape/config/shared';
import type { OpenNextConfig as UpstreamOpenNextConfig } from 'open-next/types/open-next.js';
import { createTemporaryBuildFile } from '../fs/temporary-file';
import { runWebBuildExclusive } from './build-coordinator';
import { resolveInstalledNodePackage } from './node-runtime-files';
import { createPackageAnalysisCache, readPackageManifest } from '../es/installed-packages';
import { copyDockerInstalledModulesForLambda } from '../es/native-dependencies';
import { getPackageFiles, runsOnLambda } from '../es/native-packages';
import { resolveNodeVersion } from '../bundlers/node-version';

type NextjsWebBundlingProps = {
  resource: PackagedNextjsWeb;
  distFolderPath: string;
  activity: PackagingActivity;
  existingDigests: { [key in keyof PackagedNextjsWeb['_nestedResources']]?: string[] };
  cwd: string;
  environmentVars: EnvironmentVar[];
  archiveItem: ArchiveItem;
  createPackagingError: CreatePackagingError;
  executeProcess: ExecuteProcess;
  loadModuleExport: LoadModuleExport;
  runDocker: RunDocker;
  nativeDependencyInstallationRootPath: string;
  warn: (message: string) => void;
};

type PackagedFunction = { name: string; handler: string; runtime?: string | undefined };
type PackagedNextjsWeb = NextjsWeb['properties'] & {
  name: string;
  _nestedResources: {
    imageFunction: PackagedFunction;
    revalidationFunction: PackagedFunction;
    revalidationInsertFunction: PackagedFunction;
    serverEdgeFunction?: PackagedFunction | undefined;
    serverFunction?: PackagedFunction | undefined;
    warmerFunction?: PackagedFunction | undefined;
  };
};

type ImageInstall = { packages: string[]; additionalArgs?: string; os?: string; arch?: string; libc?: string };

type OpenNextConfig = Pick<UpstreamOpenNextConfig, 'buildCommand' | 'default' | 'functions'> & {
  // The pinned AWS builder supports install options absent from the older OpenNext type package.
  imageOptimization?: UpstreamOpenNextConfig['imageOptimization'] & {
    install?: ImageInstall;
  };
};

/**
 * The OpenNext release that builds a Next.js version, with the sharp version that release installs by default and the
 * platform to install it for.
 *
 * OpenNext 3 calls Next.js's own image code with the arguments it took until 15.5.15 and 16.2.4. Next.js 15.5.16 and
 * 16.2.5 changed them, so every image of the site itself failed, and OpenNext 3 cannot build Next.js 16.5 at all.
 * OpenNext 4 supports these versions. Every other version stays on OpenNext 3, which it is qualified with.
 *
 * sharp 0.35 has one package per platform, so npm can install the one for Lambda on any machine. sharp 0.32 downloads
 * its binary in an install script; the Lambda build image installs it below.
 */
export const selectOpenNextRelease = (nextVersion: string | undefined) => {
  const [major = 0, minor = 0, patch = 0] = (/^(\d+)\.(\d+)\.(\d+)/.exec(nextVersion ?? '') ?? []).slice(1).map(Number);
  const needsOpenNext4 =
    major > 16 ||
    (major === 16 && (minor > 2 || (minor === 2 && patch >= 5))) ||
    // Only 15.5: the 15.6 canaries never got the change.
    (major === 15 && minor === 5 && patch >= 16);
  return needsOpenNext4
    ? {
        package: '@opennextjs/aws@4.3.1',
        sharpVersion: '0.35.6',
        sharpPlatform: { os: 'linux', arch: 'x64', libc: 'glibc' },
        // OpenNext 3 could build these versions, so their sites may have webhooks that rely on it. From 16.5 on, API
        // routes redirect as they do in `next start`.
        needsApiSlashExemption: major < 16 || (major === 16 && minor < 5)
      }
    : { package: '@opennextjs/aws@3.10.4', sharpVersion: '0.32.6', sharpPlatform: {}, needsApiSlashExemption: false };
};

/** Any URL string: `prisma generate` reads it from the config file but does not use it. */
const PRISMA_GENERATE_PLACEHOLDER_URL = 'postgresql://stacktape:generate@127.0.0.1:5432/generate';

export const getWindowsNextBuildCommand = (nextVersion: string | undefined) => {
  const majorVersion = Number(nextVersion?.split('.')[0]);
  const webpackFlag = Number.isFinite(majorVersion) && majorVersion >= 16 ? ' --webpack' : '';
  return `npx next build${webpackFlag} && node -e "const fs=require('fs');const path=require('path');const file=path.join('.next','required-server-files.json');if(fs.existsSync(file)){const data=JSON.parse(fs.readFileSync(file,'utf8'));data.config=data.config||{};if(data.config.skipTrailingSlashRedirect===undefined)data.config.skipTrailingSlashRedirect=false;if(data.config.serverExternalPackages===undefined)data.config.serverExternalPackages=[];fs.writeFileSync(file,JSON.stringify(data,null,2));}"`;
};

export const describeNextPackagingError = (resourceName: string, error: unknown) => {
  const cause = error instanceof Error ? error.message : String(error);
  return `Error when packaging nextjs-web "${resourceName}".${cause ? `\n${cause}` : ''}`;
};

/**
 * Release date of each Next.js major. The Next.js team supports a major for two years from this date. Mirrors
 * `NEXT_RELEASE_DATES` in @opennextjs/aws (`dist/build/helper.js`), the table its build checks before the
 * `--dangerously-use-unsupported-next-version` flag below lets it continue.
 */
const NEXT_MAJOR_RELEASE_DATES: Record<number, string> = {
  12: '2021-10-26',
  13: '2022-10-26',
  14: '2023-10-26',
  15: '2024-10-21',
  16: '2025-10-21'
};
const NEWEST_KNOWN_NEXT_MAJOR = Math.max(...Object.keys(NEXT_MAJOR_RELEASE_DATES).map(Number));

/** A major newer than the table is newer than every supported major; one older than the table is long unsupported. */
const isNextMajorSupported = (major: number, now: Date) => {
  const releaseDate = NEXT_MAJOR_RELEASE_DATES[major];
  if (releaseDate === undefined) {
    return major > NEWEST_KNOWN_NEXT_MAJOR;
  }
  const supportEndDate = new Date(releaseDate);
  supportEndDate.setUTCFullYear(supportEndDate.getUTCFullYear() + 2);
  return now <= supportEndDate;
};

/** The installed Next.js version, resolved from the application directory, as OpenNext resolves it. */
export const readInstalledNextVersion = async (absoluteAppDirectory: string): Promise<string | undefined> => {
  try {
    // `createRequire` resolves relative to a file; the file does not have to exist.
    const nextPackageJsonPath = createRequire(join(absoluteAppDirectory, 'package.json')).resolve('next/package.json');
    const { version } = await readJson(nextPackageJsonPath);
    return typeof version === 'string' ? version : undefined;
  } catch {
    // Without an installed Next.js the OpenNext build fails with its own error.
    return undefined;
  }
};

/**
 * OpenNext's own warning about an unsupported Next.js major goes to the stdout Stacktape hides, so Stacktape prints its
 * own.
 */
export const warnIfNextVersionUnsupported = ({
  resourceName,
  nextVersion,
  warn,
  now = new Date()
}: {
  resourceName: string;
  nextVersion: string | undefined;
  warn: (message: string) => void;
  now?: Date;
}) => {
  const major = Number(nextVersion?.match(/^\d+/)?.[0]);
  if (!Number.isInteger(major) || isNextMajorSupported(major, now)) {
    return;
  }
  const upgradeTarget = isNextMajorSupported(NEWEST_KNOWN_NEXT_MAJOR, now)
    ? `Next.js ${NEWEST_KNOWN_NEXT_MAJOR}`
    : 'a supported Next.js major';
  warn(
    `\`${resourceName}\` uses Next.js ${major}, which is no longer supported by the Next.js team and gets no security ` +
      `fixes. Upgrade to ${upgradeTarget}. See https://nextjs.org/support-policy.`
  );
};

export const hasDefaultPrismaSchema = (absoluteAppDirectory: string) =>
  isFileAccessible(join(absoluteAppDirectory, 'prisma', 'schema.prisma'));

export const createNextjsWebArtifacts = async ({
  resource,
  activity,
  existingDigests,
  distFolderPath,
  cwd,
  environmentVars,
  archiveItem,
  createPackagingError,
  executeProcess,
  loadModuleExport,
  runDocker,
  nativeDependencyInstallationRootPath,
  warn
}: NextjsWebBundlingProps) => {
  const copyEnv = hostBuildEnvironment(process.env);
  const absoluteAppDirectory = join(cwd, resource.appDirectory || '.');
  const nextVersion = await readInstalledNextVersion(absoluteAppDirectory);
  warnIfNextVersionUnsupported({ resourceName: resource.name, nextVersion, warn });
  const openNextRelease = selectOpenNextRelease(nextVersion);
  environmentVars.forEach((env) => {
    copyEnv[env.name] = String(env.value);
  });
  await runWebBuildExclusive({
    workingDirectory: absoluteAppDirectory,
    build: async () => {
      const buildNextjsProjectStep = activity.child({ kind: 'BUILD_NEXTJS_PROJECT', title: 'Building Nextjs project' });
      const configFileName = await createTemporaryOpenNextConfigFile({
        resource,
        cwd,
        defaultImageInstall: {
          // OpenNext reads SHARP_VERSION only when it gets no install options.
          packages: [`sharp@${copyEnv.SHARP_VERSION ?? openNextRelease.sharpVersion}`],
          ...openNextRelease.sharpPlatform
        },
        createPackagingError,
        loadModuleExport
      });
      const configFilePath = join(absoluteAppDirectory, configFileName);
      let temporaryNextConfigPath: string | undefined;
      const openNextDir = join(absoluteAppDirectory, '.open-next');
      await remove(openNextDir);
      try {
        if (hasDefaultPrismaSchema(absoluteAppDirectory)) {
          await executeProcess('npx', ['--no-install', 'prisma', 'generate'], {
            cwd: absoluteAppDirectory,
            // Prisma 7 evaluates `env('DATABASE_URL')` in prisma.config.ts before it generates, and fails when the
            // variable is missing; generation never connects, so a placeholder is enough. The real value is set on the
            // deployed Lambda. A value already in the environment wins.
            env: { DATABASE_URL: PRISMA_GENERATE_PLACEHOLDER_URL, ...copyEnv },
            disableStderr: true,
            disableStdout: true,
            inheritEnvVarsExcept: []
          });
        }
        temporaryNextConfigPath = await ensureNextConfig(absoluteAppDirectory);
        // OpenNext refuses a Next.js major two years after its release date (Next 15 since 2026-10-22), whatever the
        // app or the pinned builder can do. The qualified pin decides support, not the calendar; the user is warned
        // above. Its argument parser ignores a flag without a value, hence `true`.
        await executeProcess(
          'npx',
          [
            '--yes',
            openNextRelease.package,
            'build',
            '--config-path',
            configFileName,
            '--dangerously-use-unsupported-next-version',
            'true'
          ],
          {
            cwd: absoluteAppDirectory,
            env: { ...copyEnv },
            disableStderr: true,
            disableStdout: true,
            inheritEnvVarsExcept: []
          }
        );
      } catch (error) {
        throw createPackagingError({
          type: 'PACKAGING',
          message: describeNextPackagingError(resource.name, error),
          cause: error
        });
      } finally {
        await Promise.all([
          remove(configFilePath),
          ...(temporaryNextConfigPath ? [remove(temporaryNextConfigPath)] : [])
        ]);
      }

      await emptyDir(distFolderPath);
      try {
        await move(openNextDir, distFolderPath);
      } catch {
        await copy(openNextDir, distFolderPath);
        await remove(openNextDir);
      }
      buildNextjsProjectStep.succeed();
    }
  });

  const bundlingNextjsFunctionsStep = activity.child({
    kind: 'BUNDLING_NEXTJS_FUNCTIONS',
    title: 'Bundling Nextjs functions'
  });
  // moving /assets and /cache for better bucket upload
  await moveAssetsForUpload({ distFolderPath });
  if (openNextRelease.needsApiSlashExemption) {
    await keepApiRoutesWithoutSlashRedirect({ distFolderPath, resourceName: resource.name, createPackagingError });
  }
  // create wrapper for index.mjs of server (edge) lambda to allow injecting env variables to edge lambda
  // also this helps some nextjs middleware bullshit which needs to be further studied
  // also preparation for streaming which is now not enabled due to being experimental
  await createServerWrapper({ distFolderPath, resource });
  // create custom resource wrapper to use open-next built dynamo inserter resource
  await createDynamoInsertWrapper({ distFolderPath });

  await ensureLambdaSharp({
    resourceName: resource.name,
    imageFunctionPath: join(distFolderPath, 'image-optimization-function'),
    installSharpForLambda: (sharp, imageFunctionPath) =>
      copyDockerInstalledModulesForLambda({
        dependencies: [sharp],
        installationRootPath: nativeDependencyInstallationRootPath,
        distFolderPath: imageFunctionPath,
        lambdaRuntimeVersion: resolveNodeVersion({
          runtime: resource._nestedResources.imageFunction.runtime,
          target: 'lambda'
        }),
        dockerBuildOutputArchitecture: 'linux/amd64',
        runDocker
      }),
    createPackagingError
  });

  const {
    serverEdgeFunction: nestedServerEdgeFunction,
    serverFunction: nestedServerFunction,
    warmerFunction: nestedWarmerFunction
  } = resource._nestedResources;
  const [
    imageFunction,
    revalidationFunction,
    revalidationInsertFunction,
    serverEdgeFunction,
    serverFunction,
    warmerFunction
  ] = await Promise.all([
    runPartActivity(activity, 'imageFunction', (partActivity) =>
      buildUsingCustomArtifact({
        distFolderPath: join(distFolderPath, 'imageFunction'),
        cwd,
        existingDigests: existingDigests.imageFunction ?? [],
        name: resource._nestedResources.imageFunction.name,
        packagePath: join(distFolderPath, 'image-optimization-function'),
        activity: partActivity,
        handler: resource._nestedResources.imageFunction.handler,
        archiveItem,
        createPackagingError
      })
    ),
    runPartActivity(activity, 'revalidationFunction', (partActivity) =>
      buildUsingCustomArtifact({
        distFolderPath: join(distFolderPath, 'revalidationFunction'),
        cwd,
        existingDigests: existingDigests.revalidationFunction ?? [],
        name: resource._nestedResources.revalidationFunction.name,
        packagePath: join(distFolderPath, 'revalidation-function'),
        activity: partActivity,
        handler: resource._nestedResources.revalidationFunction.handler,
        archiveItem,
        createPackagingError
      })
    ),
    runPartActivity(activity, 'revalidationInsertFunction', (partActivity) =>
      buildUsingCustomArtifact({
        distFolderPath: join(distFolderPath, 'revalidationInsertFunction'),
        cwd,
        existingDigests: existingDigests.revalidationInsertFunction ?? [],
        name: resource._nestedResources.revalidationInsertFunction.name,
        packagePath: join(distFolderPath, 'dynamodb-provider'),
        activity: partActivity,
        handler: resource._nestedResources.revalidationInsertFunction.handler,
        archiveItem,
        createPackagingError
      })
    ),
    nestedServerEdgeFunction &&
      runPartActivity(activity, 'serverEdgeFunction', (partActivity) =>
        buildUsingCustomArtifact({
          distFolderPath: join(distFolderPath, 'serverEdgeFunction'),
          cwd,
          existingDigests: existingDigests.serverEdgeFunction ?? [],
          name: nestedServerEdgeFunction.name,
          packagePath: join(distFolderPath, 'server-functions/default'),
          additionalDigestInput: JSON.stringify(resource.environment),
          activity: partActivity,
          handler: nestedServerEdgeFunction.handler,
          archiveItem,
          createPackagingError
        })
      ),
    nestedServerFunction &&
      runPartActivity(activity, 'serverFunction', (partActivity) =>
        buildUsingCustomArtifact({
          distFolderPath: join(distFolderPath, 'serverFunction'),
          cwd,
          existingDigests: existingDigests.serverFunction ?? [],
          name: nestedServerFunction.name,
          packagePath: join(distFolderPath, 'server-functions/default'),
          activity: partActivity,
          handler: nestedServerFunction.handler,
          archiveItem,
          createPackagingError
        })
      ),
    nestedWarmerFunction &&
      runPartActivity(activity, 'warmerFunction', (partActivity) =>
        buildUsingCustomArtifact({
          distFolderPath: join(distFolderPath, 'warmerFunction'),
          cwd,
          existingDigests: existingDigests.warmerFunction ?? [],
          name: nestedWarmerFunction.name,
          packagePath: join(distFolderPath, 'warmer-function'),
          activity: partActivity,
          handler: nestedWarmerFunction.handler,
          archiveItem,
          createPackagingError
        })
      )
  ]);
  bundlingNextjsFunctionsStep.succeed();
  return [
    imageFunction,
    revalidationFunction,
    revalidationInsertFunction,
    serverEdgeFunction,
    serverFunction,
    warmerFunction
  ].filter(Boolean);
};

/** Whether the Linux x64 builds of sharp's addon and of libvips, the library it loads, are installed. */
const hasLambdaSharp = async (nodeModulesPath: string) => {
  // sharp keeps both in its own directory up to 0.32, and in `@img/*` packages since 0.33.
  const directories = [join(nodeModulesPath, 'sharp'), ...(await listImgPackages(nodeModulesPath))];
  const cache = createPackageAnalysisCache();
  const files = await Promise.all(directories.map((directory) => getPackageFiles(directory, cache)));
  const lambdaFiles = files
    .flatMap(({ compiled }) => compiled)
    .filter(({ format }) => format === 'linux-x64')
    .map(({ path }) => basename(path));
  return (
    lambdaFiles.some((name) => name.startsWith('sharp') && name.endsWith('.node')) &&
    lambdaFiles.some((name) => name.startsWith('libvips'))
  );
};

const listImgPackages = async (nodeModulesPath: string) => {
  const scopePath = join(nodeModulesPath, '@img');
  return dirExists(scopePath) ? (await readdir(scopePath)).map((name) => join(scopePath, name)) : [];
};

/**
 * Leaves the image function with the sharp binaries Lambda loads, and no others.
 *
 * OpenNext installs sharp without its install scripts and reports success when the binaries are missing. The exact
 * version it installed is then installed again in the Lambda build image, before the ZIP is hashed.
 */
export const ensureLambdaSharp = async ({
  resourceName,
  imageFunctionPath,
  installSharpForLambda,
  createPackagingError
}: {
  resourceName: string;
  imageFunctionPath: string;
  installSharpForLambda: (sharp: { name: string; version: string }, imageFunctionPath: string) => Promise<void>;
  createPackagingError: CreatePackagingError;
}) => {
  const sharp = await resolveInstalledNodePackage({
    applicationRoot: imageFunctionPath,
    packageName: 'sharp',
    traceBasePath: imageFunctionPath
  });
  if (!sharp) {
    throw createPackagingError({
      type: 'PACKAGING',
      message: `Could not resolve the sharp runtime package for nextjs-web "${resourceName}" image optimization.`
    });
  }
  const nodeModulesPath = join(imageFunctionPath, 'node_modules');
  if (!(await hasLambdaSharp(nodeModulesPath))) {
    // Replace host binaries and command links instead of overlaying them with the Docker installation's symlinks.
    await Promise.all(['sharp', '@img', '.bin'].map((name) => remove(join(nodeModulesPath, name))));
    await installSharpForLambda(sharp, imageFunctionPath);
    if (!(await hasLambdaSharp(nodeModulesPath))) {
      throw createPackagingError({
        type: 'PACKAGING',
        message: `The image function of nextjs-web "${resourceName}" has no sharp ${sharp.version} binary for Linux x64, so it could not resize images. Stacktape also tried to install sharp in the Lambda build image. Check that the npm registry you use has the optional packages of sharp, such as @img/sharp-linux-x64 and @img/sharp-libvips-linux-x64.`
      });
    }
  }
  // npm before 10.4 also installs builds for musl (Alpine), and npm 8 and 9 the ones for this machine.
  await Promise.all(
    (await listImgPackages(nodeModulesPath)).map(async (packagePath) => {
      if (!runsOnLambda(await readPackageManifest(packagePath), 'x64')) await remove(packagePath);
    })
  );
};

const ROUTING_REDIRECT_CONDITION =
  /(new URL\(([\w$]+)\.rawPath,\s*["'`]http:\/\/localhost["'`]\)[^{}]{0,400}?\|\|\s*[\w$]+\.skipTrailingSlashRedirect)(?=\s*\))/g;

/**
 * Keeps OpenNext 4 from redirecting API routes because of a slash at the end of the URL, as OpenNext 3 never did.
 *
 * Without this, `/api/webhook/` answers 308, and with `trailingSlash: true` so does `/api/webhook`. Many webhook
 * senders don't follow redirects. OpenNext has no option for it, so the condition OpenNext 3 has is added to the built
 * server code. It covers `/api/` at the root only, as in OpenNext 3, which redirected API routes below a `basePath`.
 *
 * The cost: middleware sees both URLs, so one that compares exact paths must check both.
 */
export const exemptApiRoutesFromSlashRedirect = (serverCode: string): string | undefined => {
  let matches = 0;
  const patched = serverCode.replace(ROUTING_REDIRECT_CONDITION, (condition: string, _all, event: string) => {
    matches += 1;
    return `${condition}||${event}.rawPath.startsWith("/api/")`;
  });
  return matches === 1 ? patched : undefined;
};

const keepApiRoutesWithoutSlashRedirect = async ({
  distFolderPath,
  resourceName,
  createPackagingError
}: {
  distFolderPath: string;
  resourceName: string;
  createPackagingError: CreatePackagingError;
}) => {
  const functionPath = join(distFolderPath, 'server-functions', 'default');
  const entryPath = join(functionPath, 'index.mjs');
  const entry = await readFile(entryPath, 'utf8');
  // In a monorepo the entry only re-exports the handler from the application's directory.
  const applicationEntry = /^export \{ handler \} from "(.+)";$/.exec(entry.trim())?.[1];
  const serverPath = applicationEntry ? join(functionPath, applicationEntry) : entryPath;
  const serverCode = applicationEntry ? await readFile(serverPath, 'utf8') : entry;
  // With an external middleware the routing, and with it the redirect, is not in the server function.
  if (!serverCode.includes('skipTrailingSlashRedirect')) return;
  const patched = exemptApiRoutesFromSlashRedirect(serverCode);
  if (patched === undefined) {
    throw createPackagingError({
      type: 'PACKAGING',
      message: `Could not prepare the server function of nextjs-web "${resourceName}": the code OpenNext built for redirects is not the expected one, so API routes could answer webhooks with a redirect.`
    });
  }
  await writeFile(serverPath, patched);
};

const ensureNextConfig = async (absoluteAppDirectory: string): Promise<string | undefined> => {
  const nextConfigNames = ['next.config.ts', 'next.config.js', 'next.config.mjs', 'next.config.cjs'];
  const appDirectoryContents = new Set(await readdir(absoluteAppDirectory));
  if (nextConfigNames.some((fileName) => appDirectoryContents.has(fileName))) return undefined;

  // Next.js itself permits no config, but OpenNext currently requires a conventional config filename before it will
  // invoke Next. The file is exclusively created for the build and removed on both success and failure.
  const temporaryNextConfigPath = join(absoluteAppDirectory, 'next.config.mjs');
  await writeFile(temporaryNextConfigPath, 'export default {};\n', { flag: 'wx' });
  return temporaryNextConfigPath;
};

const moveAssetsForUpload = async ({ distFolderPath }: { distFolderPath: string }) => {
  return Promise.all([
    move(join(distFolderPath, 'assets'), join(distFolderPath, 'bucket-content', '_assets')),
    move(join(distFolderPath, 'cache'), join(distFolderPath, 'bucket-content', '_cache'))
  ]);
};

/**
 * Writes the handlers of the server and image functions. A regional function checks that each request came through
 * the CDN before OpenNext handles it; the server wrapper of a streaming site streams too. The edge server function,
 * which has no function URL, gets the stack's environment variables injected instead.
 */
const createServerWrapper = async ({
  distFolderPath,
  resource
}: {
  distFolderPath: string;
  resource: PackagedNextjsWeb;
}) => {
  const serverWrapperPath = join(distFolderPath, 'server-functions', 'default', 'index-wrap.mjs');
  const serverWrapper = resource._nestedResources.serverEdgeFunction
    ? `process.env = { ...process.env, ...${EDGE_LAMBDA_ENV_ASSET_REPLACER_PLACEHOLDER} };

export const handler = async (event, context) => {
  const { handler: rawHandler} = await import("./index.mjs");
  return rawHandler(event, context);
};
`
    : getPassthroughWrapperSource({ handlerFileName: 'index.mjs', streaming: Boolean(resource.streamingEnabled) });
  await writeFile(serverWrapperPath, serverWrapper);
  await writeFile(
    join(distFolderPath, 'image-optimization-function', 'index-wrap.mjs'),
    getPassthroughWrapperSource({ handlerFileName: 'index.mjs' })
  );
};

const createDynamoInsertWrapper = async ({ distFolderPath }: { distFolderPath: string }) => {
  const needsDynamoInserterFunction = dirExists(join(distFolderPath, 'dynamodb-provider'));
  const newIndexFilePath = join(distFolderPath, 'dynamodb-provider', 'index-wrap.mjs');
  const newIndexFileContent = `
export const handler = async (event, context) => {
  ${needsDynamoInserterFunction ? 'const { handler: rawHandler} = await import("./index.mjs");' : ''}
  let error;
  let physicalResourceId;
  let data;
  ${
    needsDynamoInserterFunction
      ? `try {
   const { PhysicalResourceId, Data } = await rawHandler(event, context);
   physicalResourceId = PhysicalResourceId;
   data = Data;
  } catch (err) {
    console.error(err);
    error = err;
  }`
      : ''
  }
  await respondToCf(
    {
      event,
      logGroupName: context.logGroupName,
      error,
      physicalResourceId,
      data
    }
  )
};

const respondToCf = async ({
  event,
  error,
  physicalResourceId,
  data,
  logGroupName
}) => {
  const body = {
    LogicalResourceId: event.LogicalResourceId,
    PhysicalResourceId: physicalResourceId || 'stpservicecustomresource',
    RequestId: event.RequestId,
    StackId: event.StackId,
    Status: error ? 'FAILED' : 'SUCCESS',
    // maximum size for reason is 4k therefore we truncate error response
    Reason: error
      ? \`\n\${\`\${error}\`.slice(0, 800)}\n\nSee custom resource logs at:\n\${consoleLinks.logGroup(
          process.env.AWS_REGION,
          logGroupName
        )}\`
      : 'Custom resource success',
    Data: data || {}
  };

  const stringifiedBody = JSON.stringify(body);

  return global.fetch(event.ResponseURL, {
    headers: { 'content-length': \`\${stringifiedBody.length}\` },
    method: 'PUT',
    body: stringifiedBody
  });
};
`;
  return outputFile(newIndexFilePath, newIndexFileContent);
};

const createTemporaryOpenNextConfigFile = async ({
  resource,
  cwd,
  defaultImageInstall,
  createPackagingError,
  loadModuleExport
}: {
  resource: PackagedNextjsWeb;
  cwd: string;
  defaultImageInstall: ImageInstall;
  createPackagingError: CreatePackagingError;
  loadModuleExport: LoadModuleExport;
}) => {
  const openNextConfig = await getOpenNextConfig({
    resource,
    cwd,
    defaultImageInstall,
    createPackagingError,
    loadModuleExport
  });
  const fileContent = `const config = ${JSON.stringify(openNextConfig, null, 4)};

export default config;
`;
  const { fileName } = await createTemporaryBuildFile({
    contents: fileContent,
    directoryPath: join(cwd, resource.appDirectory || '.'),
    prefix: 'stp-open-next-',
    suffix: '.config.ts'
  });
  return fileName;
};

const getOpenNextConfig = async ({
  resource,
  cwd,
  defaultImageInstall,
  createPackagingError,
  loadModuleExport
}: {
  resource: PackagedNextjsWeb;
  cwd: string;
  defaultImageInstall: ImageInstall;
  createPackagingError: CreatePackagingError;
  loadModuleExport: LoadModuleExport;
}): Promise<OpenNextConfig> => {
  const openNextConfigFileNames = new Set([
    'open-next.config.ts',
    'open-next.config.js',
    'open-next.config.mjs',
    'open-next.config.cjs'
  ]);
  const appDirectoryContents = await readdir(join(cwd, resource.appDirectory || '.'));
  const existingOpenNextConfigFile = appDirectoryContents.find((fileName) => openNextConfigFileNames.has(fileName));
  let userOpenNextConfig: OpenNextConfig = { default: { runtime: 'node' } };
  if (existingOpenNextConfigFile) {
    const existingOpenNextConfigFilePath = join(cwd, resource.appDirectory || '.', existingOpenNextConfigFile);
    userOpenNextConfig = await loadModuleExport<OpenNextConfig>({
      filePath: existingOpenNextConfigFilePath,
      exportName: 'default'
    });

    if (userOpenNextConfig.functions) {
      throw createPackagingError({
        type: 'PACKAGING',
        message: `Error when packaging nextjs-web "${resource.name}".\n\n Your config file ${kleur.underline(existingOpenNextConfigFile)} specifies "functions" property, which is currently not supported.`
      });
    }
  }
  const absoluteAppDirectory = join(cwd, resource.appDirectory || '.');
  const installedNextVersion = await readJson(join(absoluteAppDirectory, 'node_modules', 'next', 'package.json'))
    .then((packageJson) => (typeof packageJson.version === 'string' ? packageJson.version : undefined))
    .catch(() => undefined);
  const windowsDefaultBuildCommand = getWindowsNextBuildCommand(installedNextVersion);
  const buildCommand = resource.buildCommand || (process.platform === 'win32' ? windowsDefaultBuildCommand : undefined);
  // OpenNext swallows native install failures and then emits no sharp package. Its host install only needs package
  // metadata: when it leaves no binary for Lambda, Stacktape installs sharp in the Lambda build image afterwards.
  // sharp's binaries are optional packages, which the project's npm settings may leave out.
  const imageInstall = userOpenNextConfig.imageOptimization?.install ?? defaultImageInstall;

  const finalConfig: OpenNextConfig = {
    ...userOpenNextConfig,
    imageOptimization: {
      ...userOpenNextConfig.imageOptimization,
      install: {
        ...imageInstall,
        additionalArgs: `${imageInstall.additionalArgs ?? ''} --include=optional --ignore-scripts`.trim()
      }
    },
    ...(buildCommand ? { buildCommand } : {})
  };
  if (resource.useEdgeLambda) {
    finalConfig.default.placement = 'global';
    finalConfig.default.override = { ...finalConfig.default.override, converter: 'aws-cloudfront' };
  }
  if (resource.streamingEnabled) {
    finalConfig.default.override = { ...finalConfig.default.override, wrapper: 'aws-lambda-streaming' };
  }
  return finalConfig;
};
