import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createSingleCopyPlugin } from './single-copy-plugin';

const REPOSITORY_ROOT = join(import.meta.dir, '../../../..');

// The CLI uses one command of an AWS client that a workspace package loads whole on demand. The rest of the client
// belongs in a file of its own. When the plugin dropped the client's side-effect information, the rest moved into the
// CLI's file whenever the package's import was resolved first, so two builds of the same code differed and the release
// rejected its own source maps. Several builds, because that was a race.
test('a package that the CLI and a workspace package share is split the same way in every build', async () => {
  const entry = join(REPOSITORY_ROOT, 'apps/cli/src/entry.ts');
  const command = join(REPOSITORY_ROOT, 'apps/cli/src/command.ts');
  const workspacePackage = join(REPOSITORY_ROOT, 'packages/aws-read-only/src/load-client.ts');
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const build = await Bun.build({
      entrypoints: [entry],
      files: {
        [entry]: `import { load } from ${JSON.stringify(workspacePackage)};
import ${JSON.stringify(command)};
console.log(load);`,
        [command]: "import { StopDBInstanceCommand } from '@aws-sdk/client-rds';\nconsole.log(StopDBInstanceCommand);",
        [workspacePackage]: "export const load = () => import('@aws-sdk/client-rds');"
      },
      target: 'bun',
      splitting: true,
      metafile: true,
      plugins: [createSingleCopyPlugin()]
    });
    const commandsPerFile = Object.values(build.metafile!.outputs).map(({ inputs }) =>
      Object.keys(inputs).filter((path) => path.includes('client-rds/dist-es/commands/'))
    );
    expect(commandsPerFile).toContainEqual([expect.stringContaining('/StopDBInstanceCommand.js')]);
  }
});
