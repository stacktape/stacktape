import { shellQuote } from '../../../config/cli/public-names';
import type { StarterProjectMetadata } from '@scripts/types';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { localStatePaths } from 'src/config/local-state-paths';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stpErrors } from '@errors';
import { fsPaths } from 'src/config/runtime-paths';
import type { ConfigPriceEstimate } from '@domain-services/price-estimate/estimate';
import { estimateConfigYaml } from 'src/init/pricing';
import { deleteDirectoryContent } from '@utils/fs-utils';
import { unzip } from '@utils/unzip';
import color from 'picocolors';
import { parse as parseYaml } from 'yaml';
import {
  appendResourceRows,
  formatResourceType,
  getResourceCostLabel,
  getStackCostLabel
} from '../utils/output-formatting';
import { printInitPreflight, promptConfigFormat } from '../utils/ui';
import {
  createWriteStream,
  ensureDir,
  existsSync,
  move,
  pathExists,
  readdir,
  readdirSync,
  readFile,
  remove,
  stat,
  statSync
} from 'fs-extra';
import {
  addDefaultTsConfigIfNeeded,
  adjustPackageJson,
  keepConfigInFormat,
  getAvailableStartersMetadata,
  promptTargetDirectory,
  starterCommands
} from './utils';

/**
 * Creates a project from a starter and prints the commands that put it on AWS.
 *
 * `region` is the one `stacktape init` writes into a new config; `regionChoice` says why, as the end of a sentence.
 */
export const initUsingStarterProject = async ({ region, regionChoice }: { region: string; regionChoice: string }) => {
  const availableStarters = await getAvailableStartersMetadata({
    startersMetadataFilePath: fsPaths.startersMetadataFilePath()
  });

  let projectToUse: (typeof availableStarters)[number] | undefined;
  if (globalStateManager.args.starterId) {
    projectToUse = availableStarters.find(
      (s) =>
        s.starterProjectId === globalStateManager.args.starterId ||
        `starter-${s.starterProjectId}` === globalStateManager.args.starterId
    );
    if (!projectToUse) {
      throw stpErrors.e506({ projectId: globalStateManager.args.starterId });
    }
  } else {
    const selectedName = await tuiManager.promptSelect({
      message: 'Choose a starter project',
      options: availableStarters.map((s) => ({ label: s.name, value: s.name }))
    });
    projectToUse = availableStarters.find((s) => s.name === selectedName);
    if (!projectToUse) {
      throw new Error(`The starter project ${selectedName} is not among the offered ones.`);
    }
  }

  printInitPreflight({ projectName: projectToUse.starterProjectId });

  const { initializeProjectTo, projectDirectory, configFormat: configFormatArg } = globalStateManager.args;
  const targetDirectory = initializeProjectTo || projectDirectory || (await promptTargetDirectory());

  // `resolve`, not `join`: an absolute target (`C:\projects\app` or `/home/me/app`) must not be nested in the cwd.
  const absoluteProjectPath = resolve(process.cwd(), targetDirectory);

  const dirOrFileExists = existsSync(absoluteProjectPath);
  if (dirOrFileExists) {
    if (statSync(absoluteProjectPath).isDirectory()) {
      const contents = readdirSync(absoluteProjectPath);
      if (contents.length) {
        tuiManager.warn(
          `${tuiManager.prettyFilePath(absoluteProjectPath)} isn't empty. Continuing permanently deletes its files, including hidden ones.`
        );
        const confirmed = await tuiManager.promptConfirm({
          message: 'Delete all files and continue?'
        });
        if (!confirmed) {
          return;
        }
        await deleteDirectoryContent(absoluteProjectPath);
      }
    } else {
      tuiManager.warn(
        `Couldn't use ${tuiManager.prettyFilePath(absoluteProjectPath)} because it's a file. Choose a folder instead.`
      );
      return;
    }
  }

  await downloadStarterFromGithub({ githubLink: projectToUse.githubLink, targetDirectory: absoluteProjectPath });

  // Read the YAML config before the chosen format may delete it. The TypeScript config describes the same resources.
  const yamlConfigPath = join(absoluteProjectPath, 'stacktape.yml');
  const yamlConfig = (await pathExists(yamlConfigPath)) ? await readFile(yamlConfigPath, 'utf8') : undefined;
  const costEstimation = yamlConfig === undefined ? undefined : await estimateConfigYaml(yamlConfig, region);
  const commands = starterCommands({
    projectName: projectToUse.starterProjectId,
    region,
    awsAccount: globalStateManager.args.awsAccount,
    resources: yamlConfig === undefined ? {} : (parseYaml(yamlConfig)?.resources ?? {})
  });

  const configFormat = configFormatArg ?? (await promptConfigFormat());
  await keepConfigInFormat({ absoluteProjectPath, chosenFormat: configFormat });

  if (projectToUse.projectType === 'es') {
    await adjustPackageJson({ absoluteProjectPath, metadata: projectToUse });
    await addDefaultTsConfigIfNeeded({ absoluteProjectPath, metadata: projectToUse });
  }

  displayResult({
    targetDirectory,
    absoluteProjectPath,
    projectToUse,
    costEstimation,
    configFormat,
    commands,
    regionChoice
  });
};

const downloadStarterFromGithub = async ({
  githubLink,
  targetDirectory
}: {
  githubLink: string;
  targetDirectory: string;
}) => {
  const { owner, repo } = parseGithubRepo(githubLink);
  if (!owner || !repo) {
    throw new Error(`Couldn't read starter link ${githubLink}. Use a GitHub repository URL.`);
  }
  const archiveUrl = `https://codeload.github.com/${owner}/${repo}/zip/HEAD`;
  const archivePath = localStatePaths.starterArchiveFile({ targetDirectory, id: Date.now() });
  await ensureDir(targetDirectory);
  await downloadArchive({ archiveUrl, archivePath });
  const { outputDirPath } = await unzip({ zipFilePath: archivePath, outputDir: targetDirectory });
  const capsuleDirPath = await resolveStarterRoot({ targetDirectory, outputDirPath });
  const itemsInStarterDir = await readdir(capsuleDirPath);
  await Promise.all(
    itemsInStarterDir.map((item) => {
      return move(join(capsuleDirPath, item), join(targetDirectory, item), { overwrite: true });
    })
  );
  await Promise.all([remove(archivePath), remove(capsuleDirPath)]);
};

const downloadArchive = async ({ archiveUrl, archivePath }: { archiveUrl: string; archivePath: string }) => {
  const response = await fetch(archiveUrl);
  if (!response.ok || !response.body) {
    throw new Error(`Couldn't download starter from ${archiveUrl}. Check the URL and your internet connection.`);
  }
  await pipeline((Readable as any).fromWeb(response.body), createWriteStream(archivePath));
};

const parseGithubRepo = (githubLink: string) => {
  if (githubLink.startsWith('https://github.com/')) {
    const { pathname } = new URL(githubLink);
    const [owner, repo] = pathname
      .replace(/^\//, '')
      .replace(/\/$/, '')
      .replace(/\.git$/, '')
      .split('/');
    return { owner, repo };
  }
  if (githubLink.startsWith('github:')) {
    const [owner, repo] = githubLink.replace('github:', '').split('/');
    return { owner, repo };
  }
  return { owner: '', repo: '' };
};

const resolveStarterRoot = async ({
  targetDirectory,
  outputDirPath
}: {
  targetDirectory: string;
  outputDirPath: string;
}) => {
  if (outputDirPath && (await pathExists(outputDirPath))) {
    const stats = await stat(outputDirPath);
    if (stats.isDirectory()) {
      return outputDirPath;
    }
  }
  const itemsInTargetDir = await readdir(targetDirectory);
  const capsuleDirName = itemsInTargetDir.find((name) => !name.endsWith('.zip'));
  if (!capsuleDirName) {
    throw new Error("Couldn't unpack the starter because the download has no project folder. Try another starter.");
  }
  return join(targetDirectory, capsuleDirName);
};

const displayResult = ({
  targetDirectory,
  absoluteProjectPath,
  projectToUse,
  costEstimation,
  configFormat,
  commands,
  regionChoice
}: {
  targetDirectory: string;
  absoluteProjectPath: string;
  projectToUse: StarterProjectMetadata;
  /** Priced locally; undefined when the configuration could not be priced. */
  costEstimation: ConfigPriceEstimate | undefined;
  configFormat: 'typescript' | 'yaml';
  commands: ReturnType<typeof starterCommands>;
  regionChoice: string;
}) => {
  const configFile = configFormat === 'typescript' ? 'stacktape.ts' : 'stacktape.yml';
  const hasCosts = costEstimation !== undefined;

  type ResourceRow = { name: string; type: string; cost: string };
  const rows: ResourceRow[] = [];
  for (const resource of projectToUse.usedResources) {
    const friendlyType = formatResourceType(resource.type);
    rows.push({
      name: resource.name,
      type: friendlyType,
      cost: getResourceCostLabel(costEstimation?.summary, resource.name)
    });
  }

  const lines: string[] = [];
  lines.push(
    `${color.green('✓')} Created project in ${tuiManager.prettyFilePath(absoluteProjectPath)} (${configFile})\n`
  );

  appendResourceRows({
    lines,
    heading: 'Resources:',
    rows,
    hasCosts,
    makeBold: tuiManager.makeBold.bind(tuiManager)
  });

  if (costEstimation) {
    lines.push(`\n${color.dim('Estimated monthly cost:')} ${getStackCostLabel(costEstimation.summary)}`);
  }

  lines.push(`${color.dim('Region:')} ${regionChoice}`);

  lines.push('');
  lines.push(tuiManager.makeBold('Go to the project folder:'));
  lines.push(`  ${tuiManager.colorize('yellow', 'cd')} ${shellQuote(targetDirectory)}`);
  if (commands.secrets.length) {
    lines.push(
      tuiManager.makeBold(
        commands.secrets.length === 1
          ? 'Create the required secret. The command will ask for its value:'
          : 'Create the required secrets. Each command will ask for its value:'
      )
    );
    lines.push(...commands.secrets.map((command) => `  ${command}`));
  }
  lines.push(tuiManager.makeBold('Run locally in dev mode. This also deploys a small stack to AWS:'));
  lines.push(`  ${commands.dev}`);
  lines.push(tuiManager.makeBold('Deploy to AWS:'));
  lines.push(`  ${commands.deploy}`);

  tuiManager.printBox({ title: projectToUse.name, lines });
};
