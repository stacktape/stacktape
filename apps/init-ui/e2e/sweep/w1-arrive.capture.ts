import type { Page } from '@playwright/test';
import { journey } from './shoot';
import {
  analyzeButton,
  closeOverlay,
  failRequest,
  holdRequest,
  openSelect,
  pause,
  pick,
  skipButton,
  toReview
} from './walk';

const { flow } = journey('w1-arrive');

/** What the replay of the findings is on, where the size shows it. */
const findingOf = (page: Page) => page.locator('.ws-finding, .ws-phone-finding').filter({ visible: true });

const NEW = 'A new developer, no Stacktape account';

flow(
  'The page opens',
  { project: 'saas-starter', account: 'signed-out', agents: ['claude-code'] },
  async ({ page, start, shoot }) => {
    const release = await holdRequest(page, '/api/handshake*');
    const wizard = await start({ open: false });
    await shoot({
      title: 'Connecting',
      note: 'They ran npx stacktape init; the browser tab just opened and the CLI takes a second to answer.',
      moving: true,
      reach: async () => {
        await page.goto(wizard.url);
        await page.getByText('Connecting to stacktape init').waitFor();
        await pause(page, 400);
      }
    });
    release();
    await shoot({
      title: 'Start',
      note: `${NEW}, ran npx stacktape init in a Next.js app. Claude Code is installed on their machine. This is the first screen they see.`,
      reach: () => analyzeButton(page).waitFor()
    });
    await shoot({
      title: 'Start, analyzer menu open',
      note: 'They opened the Analyzer select. Claude Code is installed, Codex is not.',
      overlay: true,
      reach: () => openSelect(page, page.locator('.w-analyzer-select'))
    });
    await closeOverlay(page);
    await shoot({
      title: 'Start, model menu open',
      note: 'They opened the Model select: which Claude model analyzes the code.',
      overlay: true,
      reach: () => openSelect(page, page.locator('.w-model-select'))
    });
    await shoot({
      title: 'Start, another model chosen',
      note: 'They chose the second model in the list.',
      sizes: ['desktop', 'phone'],
      reach: () => page.getByRole('option').nth(1).click()
    });
    await shoot({
      title: 'Start, analyzer without AI chosen',
      note: 'They chose “Stacktape, without AI” although Claude Code is installed. The first step’s text and time follow it.',
      reach: async () => {
        await openSelect(page, page.locator('.w-analyzer-select'));
        await pick(page, /without AI/);
      }
    });
    const releaseStart = await holdRequest(page, '/api/start');
    await shoot({
      title: 'Start, Analyze pressed',
      note: 'They pressed “Analyze my project” and the CLI has not answered yet (normally a fraction of a second).',
      sizes: ['desktop', 'phone'],
      moving: true,
      reach: async () => {
        await analyzeButton(page).click();
        await pause(page, 400);
      }
    });
    releaseStart();
  }
);

flow(
  'Start: the analysis cannot be started',
  { project: 'saas-starter', account: 'signed-out' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await failRequest(page, '/api/start');
    await shoot({
      title: 'Start, the analysis could not be started',
      note: 'They pressed “Analyze my project” and the CLI refused the request.',
      reach: async () => {
        await analyzeButton(page).click();
        await page.getByRole('alert').first().waitFor();
      }
    });
    await shoot({
      title: 'Start, the CLI stopped',
      note: 'The page is open on Start; they pressed Ctrl+C in the terminal (or the CLI crashed). They have pressed nothing on the page since.',
      reach: async () => {
        await page.reload();
        await analyzeButton(page).waitFor();
        // The CLI serves the fonts too.
        await page.evaluate(() => document.fonts.ready);
        await pause(page, 1000);
        await wizard.stop();
        await page.locator('.w-stopped').waitFor({ timeout: 30_000 });
      }
    });
  }
);

flow(
  'Start: two coding agents',
  { project: 'epic-stack', account: 'signed-out', agents: ['claude-code', 'codex'] },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Start with two agents, analyzer menu open',
      note: 'Both Claude Code and Codex are installed. They opened the Analyzer select.',
      sizes: ['desktop', 'phone'],
      overlay: true,
      reach: () => openSelect(page, page.locator('.w-analyzer-select'))
    });
    await shoot({
      title: 'Start with two agents, Codex chosen',
      note: 'They chose Codex. The Model select follows it.',
      sizes: ['desktop', 'phone'],
      reach: () => pick(page, /^Codex/)
    });
  }
);

flow(
  'Start: no coding agent',
  { project: 'go-clean-template', account: 'signed-out', agents: [] },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Start without a coding agent',
      note: 'A Go developer with no coding agent installed. Stacktape analyzes without AI.',
      reach: () => analyzeButton(page).waitFor()
    });
    await shoot({
      title: 'Start without a coding agent, analyzer menu open',
      note: 'No coding agent installed. They opened the Analyzer select: the agents it could use are greyed out.',
      overlay: true,
      reach: () => openSelect(page, page.locator('.w-analyzer-select'))
    });
  }
);

flow(
  'Start: only Codex, long project name',
  {
    project: 'full-stack-fastapi',
    account: 'signed-out',
    agents: ['codex'],
    projectName: 'acme-customer-portal-backend-services'
  },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Start with a long project name',
      note: 'Only Codex is installed. The project folder has a long name.',
      reach: () => analyzeButton(page).waitFor()
    });
  }
);

flow(
  'Start: running init again',
  { project: 'saas-starter', account: 'signed-in', existingConfig: true, target: 'updateable' },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Start on a project that already has a config',
      note: 'They are signed in, their project already has a stacktape.yml and is deployed, and they ran stacktape init again.',
      reach: () => analyzeButton(page).waitFor()
    });
  }
);

flow(
  'The analysis with Claude Code, as it really runs',
  { project: 'saas-starter', account: 'signed-out', agents: ['claude-code'], scan: 'paced' },
  async ({ page, start, shoot }) => {
    await start();
    const status = page.locator('.ws-status-text');
    await shoot({
      title: 'Analyzing, just started',
      note: 'They pressed “Analyze my project” a moment ago. Claude Code is starting to read the repository.',
      moving: true,
      reach: async () => {
        await analyzeButton(page).click();
        await page.locator('.ws-tree-row').first().waitFor();
        await pause(page, 500);
      }
    });
    await shoot({
      title: 'Analyzing, reading files',
      note: 'A few seconds in: Claude Code is reading files. (Plays sped up here; a real analysis takes about a minute.)',
      moving: true,
      reach: async () => {
        await status.filter({ hasText: 'is reading' }).waitFor({ timeout: 15_000 });
        await pause(page, 1200);
      }
    });
    await shoot({
      title: 'Analyzing, writing down what it found',
      note: 'The end of the analysis: every file is read and Claude Code is writing down the result.',
      moving: true,
      reach: () => status.filter({ hasText: 'finishing the analysis' }).waitFor({ timeout: 20_000 })
    });
    const workspace = page.locator('.ws');
    await shoot({
      title: 'Findings, the first one being written',
      note: 'The analysis is done. The page replays what it found: the first resource (the database) is being typed into stacktape.yml, next to the file that called for it.',
      moving: true,
      reach: async () => {
        await findingOf(page).first().waitFor({ timeout: 20_000 });
        await pause(page, 350);
      }
    });
    await shoot({
      title: 'Findings, the first one written and priced',
      note: 'The first finding is fully written; its monthly price has just appeared.',
      moving: true,
      reach: async () => {
        await page.locator('.ws[data-reveal-written="1"]').waitFor({ timeout: 10_000 });
      }
    });
    await shoot({
      title: 'Findings, the second one',
      note: 'The second finding (the Next.js site) is being written. Nothing was pressed; it plays by itself.',
      moving: true,
      reach: async () => {
        await findingOf(page).filter({ hasText: 'Next.js site' }).waitFor({ timeout: 10_000 });
        await pause(page, 600);
      }
    });
    await shoot({
      title: 'Findings turning into Review',
      note: 'The last finding is written; the file tree is giving way to the diagram (a quarter of a second into the change).',
      moving: true,
      reach: async () => {
        await workspace.and(page.locator('[data-phase="review"]')).waitFor({ timeout: 20_000 });
        await pause(page, 250);
      }
    });
    await shoot({
      title: 'Review has arrived',
      note: 'The end of Analyze: they are on Review without having pressed anything.',
      reach: () => pause(page, 1500)
    });
  }
);

flow(
  'The analysis takes long',
  { project: 'full-stack-fastapi', account: 'signed-out', agents: ['claude-code'], scan: 'held' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await shoot({
      title: 'Analyzing for a long time',
      note: 'A larger repository (Python and React). The analysis has been on the same step for a while; here 20 seconds, for the customer it can be a minute or more.',
      moving: true,
      reach: async () => {
        await analyzeButton(page).click();
        await page.locator('.ws-tree-row').first().waitFor();
        await pause(page, 20_000);
      }
    });
    await shoot({
      title: 'Analyzing, the page reloaded',
      note: 'They reloaded the page in the middle of the analysis.',
      sizes: ['desktop', 'phone'],
      moving: true,
      reach: async () => {
        await page.reload();
        await page.locator('.ws-tree-row').first().waitFor();
        await pause(page, 800);
      }
    });
    await shoot({
      title: 'Analyzing, the CLI stopped',
      note: 'They pressed Ctrl+C in the terminal in the middle of the analysis.',
      reach: async () => {
        await wizard.stop();
        await page.locator('.w-stopped').waitFor({ timeout: 30_000 });
      }
    });
  }
);

flow(
  'The analysis without AI',
  { project: 'go-clean-template', account: 'signed-out', agents: [], scan: 'held' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await shoot({
      title: 'Analyzing without AI',
      note: 'No coding agent on this machine: Stacktape reads the manifests itself. Normally this takes less than a second.',
      moving: true,
      reach: async () => {
        await analyzeButton(page).click();
        await page.locator('.ws-tree-row').first().waitFor();
        await pause(page, 800);
      }
    });
    wizard.release('scan');
    await shoot({
      title: 'Findings, the last one, added by Stacktape itself',
      note: 'The last finding of the Go project: its private database needs an access server, so Stacktape adds one that no line of code asked for. The strip under the tree lists everything found, with what Stacktape does not create (RabbitMQ, NATS).',
      moving: true,
      reach: async () => {
        await findingOf(page)
          .filter({ hasText: /access server/ })
          .waitFor({ timeout: 15_000 });
        await pause(page, 500);
      }
    });
  }
);

flow(
  'The analysis with Codex and four findings',
  { project: 'full-stack-fastapi', account: 'signed-out', agents: ['codex'], scan: 'held' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    const releaseTree = await holdRequest(page, '/api/tree*');
    await shoot({
      title: 'Analyzing, the file tree not read yet',
      note: 'They pressed “Analyze my project” and the page has not received the list of files yet (normally a fraction of a second).',
      sizes: ['desktop', 'phone'],
      moving: true,
      reach: async () => {
        await analyzeButton(page).click();
        await page.locator('.ws-head').waitFor();
        await pause(page, 400);
      }
    });
    releaseTree();
    await shoot({
      title: 'Analyzing with Codex',
      note: 'Codex is the only agent installed; a Python and React project. The analysis has just started.',
      sizes: ['desktop', 'phone'],
      moving: true,
      reach: async () => {
        await page.locator('.ws-tree-row').first().waitFor();
        await pause(page, 1200);
      }
    });
    wizard.release('scan');
    await shoot({
      title: 'Findings, three resources in',
      note: 'A project with four resources: the third one is being written.',
      moving: true,
      reach: async () => {
        await page.locator('.ws[data-reveal-written="2"]').waitFor({ timeout: 15_000 });
        await pause(page, 450);
      }
    });
    await shoot({
      title: 'Findings skipped',
      note: 'They pressed “Skip to review”: a quarter of a second later.',
      sizes: ['desktop', 'phone'],
      moving: true,
      reach: async () => {
        await skipButton(page).click();
        await pause(page, 250);
      }
    });
  }
);

flow(
  'The agent ran out of credit',
  { project: 'saas-starter', account: 'signed-out', agents: ['claude-code'], scan: 'fail' },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Analysis failed, out of credit',
      note: 'They pressed “Analyze my project”; Claude Code stopped in the middle because their Claude account has no credit.',
      reach: async () => {
        await analyzeButton(page).click();
        await page.getByRole('heading', { name: /may have hit a limit/ }).waitFor({ timeout: 15_000 });
      }
    });
    await shoot({
      title: 'Analysis failed, its output open',
      note: 'They opened “Show output”.',
      reach: () => page.getByRole('button', { name: 'Show output' }).click()
    });
    await holdRequest(page, '/api/start');
    await shoot({
      title: 'Analysis failed, trying without AI',
      note: 'They pressed “Analyze without AI”; the CLI has not answered yet.',
      sizes: ['desktop', 'phone'],
      moving: true,
      reach: async () => {
        await page.getByRole('button', { name: 'Analyze without AI' }).click();
        await pause(page, 400);
      }
    });
  }
);

/** Starts the analysis and waits for the screen that says it stopped. */
const analysisStopped = async (page: Page) => {
  await analyzeButton(page).click();
  await page.getByRole('heading', { name: /couldn't finish the analysis/ }).waitFor({ timeout: 15_000 });
};

flow(
  'The plan does not include the model',
  {
    project: 'saas-starter',
    account: 'signed-out',
    agents: ['claude-code'],
    scan: 'fail',
    scanError:
      "There's an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it."
  },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Analysis failed, the model was refused',
      note: 'They left the model on Opus 5.5 and pressed “Analyze my project”; their Claude plan does not include it.',
      reach: async () => {
        await analyzeButton(page).click();
        await page.getByRole('heading', { name: /couldn't use Opus 5\.5/ }).waitFor({ timeout: 15_000 });
      }
    });
  }
);

flow(
  'The agent crashed',
  {
    project: 'saas-starter',
    account: 'signed-out',
    agents: ['codex'],
    scan: 'fail',
    scanError:
      'Codex exited with 1: Error: stream disconnected before completion: error sending request for url (https://api.openai.com/v1/responses)\n    at Session.run (codex-core/src/session.rs:412)\n    at Agent.turn (codex-core/src/agent.rs:208)'
  },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Analysis failed, the agent crashed',
      note: 'Codex exited in the middle of the analysis with a network error.',
      reach: () => analysisStopped(page)
    });
  }
);

flow(
  'The agent timed out',
  { project: 'saas-starter', account: 'signed-out', agents: ['codex'], scan: 'fail', scanError: 'Codex timed out.' },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Analysis failed, the agent timed out',
      note: 'Codex did not finish within the time limit.',
      sizes: ['desktop', 'phone'],
      reach: () => analysisStopped(page)
    });
  }
);

flow(
  'The agent said nothing',
  {
    project: 'saas-starter',
    account: 'signed-out',
    agents: ['claude-code'],
    scan: 'fail',
    scanError: 'Claude Code exited with 137: '
  },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Analysis failed, the agent said nothing',
      note: 'Claude Code was killed (exit code 137) and printed nothing.',
      sizes: ['desktop', 'phone'],
      reach: () => analysisStopped(page)
    });
  }
);

flow(
  'The analysis without AI fails',
  {
    project: 'saas-starter',
    account: 'signed-out',
    agents: [],
    scan: 'fail',
    scanError: "EACCES: permission denied, scandir '/home/dev/code/saas-starter/.cache'"
  },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Analysis failed, without AI',
      note: 'No coding agent; Stacktape’s own scan hit a folder it may not read.',
      reach: async () => {
        await analyzeButton(page).click();
        await page.getByRole('heading', { name: "Couldn't finish the analysis" }).waitFor({ timeout: 15_000 });
      }
    });
  }
);

flow(
  'An empty folder, read without AI',
  { project: 'empty', account: 'signed-out', agents: ['claude-code'], scan: 'held' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await openSelect(page, page.locator('.w-analyzer-select'));
    await pick(page, /without AI/);
    await shoot({
      title: 'Analyzing an empty folder',
      note: 'They ran init in a folder with no files; the analysis is running.',
      sizes: ['desktop', 'phone'],
      moving: true,
      reach: async () => {
        await analyzeButton(page).click();
        await pause(page, 800);
      }
    });
    wizard.release('scan');
    await shoot({
      title: 'No app found, read without AI',
      note: 'They ran init in the root of a monorepo and chose to analyze without AI. Nothing runnable was found, but two folders below look like apps, and Claude Code could read it again.',
      reach: () => page.getByRole('heading', { name: 'No app found in this folder' }).waitFor({ timeout: 15_000 })
    });
    const starters = page.getByRole('tablist', { name: 'Starter apps' });
    for (const name of ['Express', 'FastAPI', 'Go (Gin)']) {
      // oxlint-disable-next-line no-await-in-loop -- one picture after another
      await shoot({
        title: `No app found, the ${name} starter`,
        note: `On “No app found in this folder”, they picked the ${name} starter project.`,
        sizes: ['desktop', 'phone'],
        viewportOnly: true,
        reach: async () => {
          await starters.getByRole('tab', { name }).click();
          await page.locator('.w-starter').scrollIntoViewIfNeeded();
        }
      });
    }
    await page
      .context()
      .grantPermissions(['clipboard-write'])
      .catch(() => {});
    await shoot({
      title: 'No app found, a command copied',
      note: 'They pressed the copy button beside the starter’s command.',
      sizes: ['desktop', 'phone'],
      hover: true,
      reach: async () => {
        await page.locator('.w-starter').getByRole('button', { name: /copy/i }).click();
        await pause(page, 250);
      }
    });
  }
);

flow(
  'An empty folder, read with Claude Code',
  { project: 'empty', account: 'signed-out', agents: ['claude-code'], nearbyApps: {} },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'No app found, nothing nearby',
      note: 'Claude Code read an empty folder: no app, and no folder below looks like one.',
      reach: async () => {
        await analyzeButton(page).click();
        await page.getByRole('heading', { name: 'No app found in this folder' }).waitFor({ timeout: 15_000 });
      }
    });
  }
);

flow(
  'A folder with one app below it',
  {
    project: 'empty',
    account: 'signed-out',
    agents: [],
    nearbyApps: { backend: 'Python' },
    projectName: 'acme-platform'
  },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'No app found, one folder below',
      note: 'No coding agent. One folder below the current one looks like an app.',
      sizes: ['desktop', 'phone'],
      reach: async () => {
        await analyzeButton(page).click();
        await page.getByRole('heading', { name: 'No app found in this folder' }).waitFor({ timeout: 15_000 });
      }
    });
  }
);

flow('The session is gone', { project: 'saas-starter', account: 'signed-out' }, async ({ page, start, shoot }) => {
  const wizard = await start();
  await analyzeButton(page).waitFor();
  await shoot({
    title: 'The link was already used',
    note: 'They pasted the link from the terminal into another browser, after it had already been opened once.',
    reach: async () => {
      await page.context().clearCookies();
      await page.goto('about:blank');
      await page.goto(wizard.url);
      await page.getByRole('heading', { name: 'This link was already used' }).waitFor();
    }
  });
  await shoot({
    title: 'The CLI could not be reached',
    note: 'The page loaded, but the CLI stopped before it answered.',
    sizes: ['desktop', 'phone'],
    reach: async () => {
      await page.route('**/api/**', (route) => route.abort());
      await page.goto('about:blank');
      await page.goto(wizard.url);
      await page.getByRole('heading', { name: 'stacktape init has stopped' }).waitFor();
    }
  });
});

flow(
  'A second tab',
  { project: 'saas-starter', account: 'signed-out', agents: ['claude-code'] },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await toReview(page);
    const second = await page.context().newPage();
    await shoot({
      title: 'A second tab of the same wizard',
      note: 'They are on Review in one tab and opened the terminal’s link again in a second tab of the same browser.',
      sizes: ['desktop', 'phone'],
      viewportOnly: true,
      on: second,
      reach: async () => {
        await second.goto(wizard.url);
        await second.locator('.rv-row, .w-hero').first().waitFor();
      }
    });
    await shoot({
      title: 'The analysis with reduced motion',
      note: 'Their system asks for reduced motion: from the analysis straight to Review, no replay of the findings.',
      sizes: ['desktop'],
      viewportOnly: true,
      on: second,
      reach: async () => {
        await second.emulateMedia({ reducedMotion: 'reduce' });
        const other = await start({ open: false });
        await second.goto(other.url);
        await analyzeButton(second).click();
        await second.locator('.rv-row').first().waitFor({ timeout: 15_000 });
      }
    });
  }
);

flow(
  'A part of the page does not load',
  { project: 'saas-starter', account: 'signed-out', agents: ['claude-code'] },
  async ({ page, start, shoot }) => {
    await page.route('**/assets/Diagram*', (route) => route.abort());
    await start();
    await shoot({
      title: 'A part of the page did not load',
      note: 'They pressed “Analyze my project” and one file of the page (the diagram’s) failed to load from the CLI. Rare; it happened by itself on a busy machine.',
      sizes: ['desktop', 'phone'],
      viewportOnly: true,
      reach: async () => {
        await analyzeButton(page).click();
        await pause(page, 8000);
      }
    });
  }
);
