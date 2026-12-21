import { join } from 'node:path';
import { PUBLISH_STARTER_PROJECTS_DIR_PATH } from 'src/config/project-paths';
import { executeGit } from '@utils/exec';
import { createRepository, getRepository } from '@scripts/support/github-api';
import { logInfo, logSuccess } from '@scripts/support/logging';
import { config as loadDotenv } from 'dotenv';
import { readdir, remove } from 'fs-extra';
import { generateAllStarterProjects } from './generate-starter-project';

// Load environment variables from .env file
loadDotenv();

const COMMIT_MESSAGE = 'Update README.md';

export const pushStarterProjects = async () => {
  await remove(PUBLISH_STARTER_PROJECTS_DIR_PATH);
  try {
    await generateAllStarterProjects({
      outputDirPath: PUBLISH_STARTER_PROJECTS_DIR_PATH,
      mode: 'github'
    });
    const starterProjects = await readdir(PUBLISH_STARTER_PROJECTS_DIR_PATH);
    logInfo('Pushing to github...');
    await Promise.all(
      starterProjects.map(async (projectPath) => {
        const repoName = `starter-${projectPath}`;
        const existingRepo = await getRepository({ name: repoName }).catch(() => null);
        if (!existingRepo) {
          await createRepository({ name: repoName });
        }
        const execGit = (command: string) =>
          executeGit(command, { cwd: join(PUBLISH_STARTER_PROJECTS_DIR_PATH, projectPath) });
        await execGit('init');
        await execGit(`remote add origin git@github.com:stacktape/${repoName}.git`).catch(async () => {
          await execGit('remote remove origin');
          await execGit(`remote add origin git@github.com:stacktape/${repoName}.git`);
        });
        await execGit('add .');
        await execGit(`commit -m "${COMMIT_MESSAGE}"`);
        await execGit('push -u origin master --force');
        await execGit('remote remove origin');
      })
    );
    logSuccess('Successfully pushed to Github.');
  } finally {
    await remove(PUBLISH_STARTER_PROJECTS_DIR_PATH);
  }
};

if (import.meta.main) {
  pushStarterProjects().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
