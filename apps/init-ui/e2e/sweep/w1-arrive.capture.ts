import { journey } from './shoot';

const { flow } = journey('w1-arrive');

flow(
  'first open',
  { project: 'saas-starter', account: 'signed-out', agents: ['claude-code'] },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Start with Claude Code found',
      note: 'They ran npx stacktape init in a Next.js app; this page opened. Claude Code is on their machine, no Stacktape account.',
      reach: () => page.getByRole('button', { name: 'Analyze my project' }).waitFor()
    });
  }
);
