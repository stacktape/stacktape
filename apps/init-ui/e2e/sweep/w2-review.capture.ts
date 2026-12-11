import type { Locator, Page } from '@playwright/test';
import type { WizardScenario } from '../fixtures';
import { journey, type FlowContext, type Shot } from './shoot';
import {
  editorStatus,
  failRequest,
  holdRequest,
  isPhone,
  openSelect,
  openTooltip,
  pause,
  pick,
  showFile,
  showPicture,
  toReview
} from './walk';

const { flow } = journey('w2-review');

/**
 * Closes an open tooltip or menu. Escape also closes an open resource, so the key is pressed only while
 * something is open over the page.
 */
const closeOverlay = async (page: Page) => {
  const overlay = page.locator('.stp-ui-tooltip, [role="listbox"]');
  /* oxlint-disable no-await-in-loop -- each Escape closes one overlay */
  for (let left = 4; left > 0 && (await overlay.count()) > 0; left -= 1) {
    await page.keyboard.press('Escape');
    await pause(page, 120);
  }
  /* oxlint-enable no-await-in-loop */
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
};

/** The world of most flows: a new developer whose machine is set up, with no Stacktape account. */
const NEWCOMER = { account: 'signed-out', agents: ['claude-code'] } as const satisfies Partial<WizardScenario>;
const SAAS: WizardScenario = { project: 'saas-starter', ...NEWCOMER };

/** Details that look the same at every width are photographed on a desktop and a phone. */
const TWO = ['desktop', 'phone'] as const;
const DESKTOP = ['desktop'] as const;

const continueButton = (page: Page) => page.getByRole('button', { name: 'Save and continue' });
/** The line of a resource that is open to its settings, and what is inside it. */
const openLine = (page: Page) => page.locator('.rv-items .rv-item[data-open]');
const settingRow = (page: Page, name: string) =>
  openLine(page)
    .locator('.rv-setting')
    .filter({ has: page.locator('.rv-setting-name', { hasText: name }) });
/** A choice for this app, under the resources. */
const choiceRow = (page: Page, name: string) =>
  page.locator('.rv-choice').filter({ has: page.locator('.rv-choice-name', { hasText: name }) });
const helpOf = (row: Locator) => row.locator(':is(.rv-setting-name, .rv-choice-name) .w-info');
const radio = (page: Page, name: RegExp) => openLine(page).locator('label.stp-ui-radio', { hasText: name });

/** Closes the resource that is open: every line of the bill is closed again. */
const closeResource = async (page: Page) => {
  const line = openLine(page).locator('.rv-row-toggle');
  if ((await line.count()) > 0) await line.click();
  await openLine(page).waitFor({ state: 'detached' });
  await page.locator('.rv-resource').waitFor({ state: 'detached' });
};

const openResource = async (page: Page, title: string) => {
  await showPicture(page);
  await closeResource(page);
  await page.locator('.rv-items .rv-row-toggle', { hasText: title }).click();
  await openLine(page).locator('.rv-resource').waitFor();
  await pause(page, 400);
};

/** A change was made: the file, the prices and the picture follow within a second. */
const afterChange = (page: Page) => pause(page, 1500);

const reviewOf = (context: FlowContext) => async () => {
  await context.start();
  await toReview(context.page);
};

/** The names of the settings on the open resource, as the page lists them. */
const settingsShown = (page: Page) =>
  openLine(page)
    .locator('.rv-setting')
    .evaluateAll((rows) =>
      rows.map((row) => ({
        name: row.querySelector('.rv-setting-name')?.firstChild?.textContent?.trim() ?? '',
        hasSelect: row.querySelector('[role="combobox"]') !== null
      }))
    );

/** Every tooltip and every select of the open resource. */
const shootDetails = async (
  { page, shoot }: FlowContext,
  label: string,
  skip: ReadonlySet<string> = new Set<string>()
) => {
  await page.evaluate(() => document.querySelector('.rv-lines')?.scrollTo(0, 0));
  /* oxlint-disable no-await-in-loop -- one picture after another */
  for (const { name, hasSelect } of await settingsShown(page)) {
    if (skip.has(name)) continue;
    const row = settingRow(page, name).first();
    // The alarms share one help mark, beside their heading.
    if ((await helpOf(row).count()) > 0) {
      await shoot({
        title: `${label}, what ${name} means`,
        note: `In the settings of ${label}, they opened the help mark beside “${name}”.`,
        sizes: TWO,
        overlay: true,
        hover: true,
        reach: () => openTooltip(page, helpOf(row))
      });
      await closeOverlay(page);
    }
    if (!hasSelect) continue;
    await shoot({
      title: `${label}, ${name} menu open`,
      note: `In the settings of ${label}, they opened the “${name}” select.`,
      sizes: TWO,
      overlay: true,
      reach: () => openSelect(page, row.locator('.rv-setting-control').getByRole('combobox'))
    });
    await closeOverlay(page);
  }
  /* oxlint-enable no-await-in-loop */
};

const shootChange = ({ page, shoot }: FlowContext, change: Omit<Shot, 'reach'> & { reach: () => Promise<unknown> }) =>
  shoot({
    sizes: TWO,
    viewportOnly: true,
    ...change,
    reach: async () => {
      await change.reach();
      await afterChange(page);
    }
  });

// ── The first look ──────────────────────────────────────────────────────────────────────────────

flow('Review as it opens', SAAS, async (context) => {
  const { page, shoot } = context;
  await shoot({
    title: 'Review',
    note: 'The analysis of their Next.js app just finished. This is the proposal: what will be created on AWS, and what it costs.',
    reach: reviewOf(context)
  });
  await shoot({
    title: 'Review, the file',
    note: 'They switched from the picture to the configuration file.',
    viewportOnly: true,
    reach: () => showFile(page)
  });
  await showPicture(page);
  await shoot({
    title: 'Review, pointing at a resource row',
    note: 'The pointer is on the database’s row.',
    sizes: ['desktop', 'narrow'],
    hover: true,
    reach: async () => {
      await page.locator('.rv-row').first().hover();
      await pause(page, 400);
    }
  });
  await shoot({
    title: 'Review, pointing at a resource on the diagram',
    note: 'The pointer is on the database in the diagram.',
    sizes: ['desktop', 'narrow'],
    hover: true,
    reach: async () => {
      await page.locator('[data-iso-kind="node"][data-iso-id="mainDatabase"]').first().hover();
      await pause(page, 600);
    }
  });
  await shoot({
    title: 'Review, a resource clicked on the diagram',
    note: 'They clicked the database in the diagram: its settings open in the list.',
    reach: async () => {
      await page.evaluate(() => document.querySelector('.rv-lines')?.scrollTo(0, 0));
      const node = page.locator('[data-iso-kind="node"][data-iso-id="mainDatabase"]').first();
      await (isPhone(page) ? node.tap() : node.click());
      await openLine(page).locator('.rv-resource').waitFor();
      await pause(page, 800);
    }
  });
  await closeResource(page);
  await page.locator('.rv-total .rv-row-toggle').click();
  await pause(page, 400);

  const tips: Array<[string, string, () => Locator]> = [
    ['the price in the bar', 'the total in the bottom bar', () => page.locator('.w-bar .w-info')],
    ['the traffic estimate', '“With traffic”', () => page.getByRole('button', { name: 'About traffic estimates' })],
    ['+ usage', 'the “+ usage” tag (pointed at)', () => page.locator('.rv-usage-tag')],
    ['Region', '“Region”', () => page.getByRole('button', { name: 'About region' })]
  ];
  for (const [title, where, target] of tips) {
    // oxlint-disable-next-line no-await-in-loop -- one picture after another
    await shoot({
      title: `Review, what ${title} means`,
      note: `They opened the help of ${where}.`,
      sizes: TWO,
      overlay: true,
      hover: true,
      reach: () => openTooltip(page, target())
    });
    // oxlint-disable-next-line no-await-in-loop -- as above
    await closeOverlay(page);
  }
  const region = page.getByRole('combobox', { name: 'Region' });
  await shoot({
    title: 'Review, region menu open',
    note: 'They opened the Region select.',
    overlay: true,
    reach: () => openSelect(page, region)
  });
  await shoot({
    title: 'Review, region menu searched',
    note: 'They typed “virg” into the Region select.',
    sizes: TWO,
    overlay: true,
    reach: async () => {
      await region.fill('virg');
      await pause(page, 300);
    }
  });
  await shoot({
    title: 'Review, region menu with nothing found',
    note: 'They typed “slovakia” into the Region select: AWS has no region there.',
    sizes: TWO,
    overlay: true,
    reach: async () => {
      await region.fill('slovakia');
      await pause(page, 300);
    }
  });
  await region.fill('').catch(() => {});
  await shootChange(context, {
    title: 'Review, region changed',
    note: 'They chose N. Virginia (us-east-1): prices and the file follow.',
    reach: () => pick(page, /us-east-1/)
  });
});

// ── A resource's settings ───────────────────────────────────────────────────────────────────────

flow('The database', SAAS, async (context) => {
  const { page, shoot } = context;
  const label = 'Postgres database';
  await shoot({
    title: `${label}, its settings`,
    note: 'They clicked the Postgres database’s row.',
    reach: async () => {
      await reviewOf(context)();
      await openResource(page, label);
    }
  });
  await shoot({
    title: `${label}, what its price is made of`,
    note: 'They opened the help mark beside the database’s price.',
    overlay: true,
    hover: true,
    reach: () => openTooltip(page, openLine(page).getByRole('button', { name: 'About this estimate' }).first())
  });
  await closeOverlay(page);
  await shootDetails(context, label);
  await shoot({
    title: `${label}, more settings open`,
    note: 'They pressed “More settings” at the end of the panel.',
    reach: () => page.locator('.rv-more').click()
  });
  await shootDetails(
    context,
    label,
    new Set((await settingsShown(page)).map(({ name }) => name).filter((name) => !/Read copies|Minor/.test(name)))
  );
  await shoot({
    title: `${label}, what Private network means`,
    note: 'They pointed at “Private network”, one of the two choices of “Reachable from”.',
    sizes: DESKTOP,
    overlay: true,
    hover: true,
    reach: () =>
      openTooltip(
        page,
        page
          .getByRole('tab', { name: /Private network/ })
          .locator('span')
          .first()
      )
  });
  await closeOverlay(page);
});

flow('The database, changed', SAAS, async (context) => {
  const { page } = context;
  await reviewOf(context)();
  await openResource(page, 'Postgres database');
  const label = 'Postgres database';
  await shootChange(context, {
    title: `${label}, a bigger instance`,
    note: 'They chose db.t4g.medium instead of db.t4g.small. The price, the picture and the file follow.',
    sizes: ['desktop', 'narrow', 'phone'],
    reach: () => radio(page, /db\.t4g\.medium/).click()
  });
  await shootChange(context, {
    title: `${label}, a standby copy`,
    note: 'They turned on “Standby copy”, which doubles the instance’s cost.',
    reach: () => page.getByRole('switch', { name: 'Standby copy' }).click()
  });
  await shootChange(context, {
    title: `${label}, more storage`,
    note: 'They chose more storage (the third option of “Storage”).',
    reach: async () => {
      const control = settingRow(page, 'Storage').first().locator('.rv-setting-control');
      const select = control.getByRole('combobox');
      if (await select.isVisible()) {
        await openSelect(page, select);
        await page.getByRole('option').nth(2).click();
      } else {
        await control.getByRole('tab').nth(2).click();
      }
    }
  });
  await shootChange(context, {
    title: `${label}, private network`,
    note: 'They made the database reachable only from the private network: an access server is added to the picture, the price and the file.',
    sizes: ['desktop', 'narrow', 'phone'],
    reach: () => page.getByRole('tab', { name: /Private network/ }).click()
  });
  await shootChange(context, {
    title: `${label}, deleting no longer blocked`,
    note: 'They turned off “Block deleting”.',
    sizes: DESKTOP,
    reach: () => page.getByRole('tablist', { name: 'Block deleting' }).getByRole('tab', { name: 'Off' }).click()
  });
  await shootChange(context, {
    title: `${label}, an alarm turned off`,
    note: 'They turned off the “Low disk space” alarm.',
    sizes: DESKTOP,
    reach: () => page.getByRole('switch', { name: 'Low disk space' }).click()
  });
  await context.shoot({
    title: 'Review after several changes',
    note: 'They closed the database after changing the database: bigger instance, standby copy, private network.',
    reach: async () => {
      await closeResource(page);
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  });
});

flow('The site', SAAS, async (context) => {
  const { page, shoot } = context;
  const label = 'Next.js site';
  await shoot({
    title: `${label}, its settings`,
    note: 'They clicked the Next.js site’s row.',
    reach: async () => {
      await reviewOf(context)();
      await openResource(page, label);
    }
  });
  await shoot({
    title: `${label}, what its price is made of`,
    note: 'The site is billed by use. They opened the help mark beside its price.',
    sizes: TWO,
    overlay: true,
    hover: true,
    reach: () => openTooltip(page, openLine(page).getByRole('button', { name: 'About this estimate' }).first())
  });
  await closeOverlay(page);
  await shoot({
    title: `${label}, more settings open`,
    note: 'They pressed “More settings” at the end of the panel.',
    sizes: TWO,
    reach: () => page.locator('.rv-more').click()
  });
  await shootDetails(context, label);
  await shoot({
    title: `${label}, what a memory price means`,
    note: 'They pointed at the price of one of the memory sizes.',
    sizes: DESKTOP,
    overlay: true,
    hover: true,
    reach: () => openTooltip(page, page.locator('.rv-size-price span').first())
  });
  await closeOverlay(page);
  await shootChange(context, {
    title: `${label}, more memory`,
    note: 'They chose 2048 MB of memory.',
    reach: () => radio(page, /2048 MB/).click()
  });
  const domain = page.getByRole('textbox', { name: 'Custom domain' });
  await shootChange(context, {
    title: `${label}, a wrong domain typed`,
    note: 'They typed “my app” as the custom domain.',
    reach: async () => {
      await domain.scrollIntoViewIfNeeded();
      await domain.fill('my app');
    }
  });
  await shootChange(context, {
    title: `${label}, a domain typed`,
    note: 'They typed “app.acme.io” as the custom domain and have not saved it yet.',
    reach: () => domain.fill('app.acme.io')
  });
  await shootChange(context, {
    title: `${label}, a domain saved`,
    note: 'They pressed Enter in the domain field, which saves it.',
    reach: () => domain.press('Enter')
  });
  await shootChange(context, {
    title: `${label}, a domain about to be removed`,
    note: 'They cleared the saved domain.',
    reach: () => domain.fill('')
  });
  await domain.fill('app.acme.io');
  await shootChange(context, {
    title: `${label}, streaming turned on or off`,
    note: 'They flipped “Stream responses”.',
    sizes: DESKTOP,
    reach: () => page.getByRole('switch', { name: 'Stream responses' }).click()
  });
  await shootChange(context, {
    title: `${label}, rendered near visitors`,
    note: 'They turned on “Render near visitors” (edge rendering), which rules out keeping instances warm.',
    reach: () => page.getByRole('switch', { name: 'Render near visitors' }).click()
  });
});

// ── The configuration file ──────────────────────────────────────────────────────────────────────

const focusEditor = (page: Page) =>
  page
    .locator('#config-file .monaco-editor')
    .first()
    .locator('textarea.inputarea, .native-edit-context')
    .first()
    .focus();

/** The editor takes Apple's keys on a phone: it goes by the browser's name, an iPhone's there. */
const inEditor = (page: Page, key: 'All' | 'End' | 'Start') =>
  page.keyboard.press(
    isPhone(page)
      ? { All: 'Meta+A', End: 'Meta+ArrowDown', Start: 'Meta+ArrowUp' }[key]
      : { All: 'Control+A', End: 'Control+End', Start: 'Control+Home' }[key]
  );

const typeAtEnd = async (page: Page, text: string) => {
  await focusEditor(page);
  await inEditor(page, 'End');
  await page.keyboard.insertText(text);
};

const replaceAll = async (page: Page, change: (text: string) => string) => {
  const text = await page.evaluate(async () => {
    const state = (await (await fetch('/api/state')).json()) as {
      composition?: { configText?: { yaml: string; typescript?: string } };
      configEdit?: { yaml: string };
    };
    return state.configEdit?.yaml ?? state.composition?.configText?.yaml ?? '';
  });
  await focusEditor(page);
  await inEditor(page, 'All');
  // Pasted, not typed: the editor indents what is typed.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((next) => navigator.clipboard.writeText(next), change(text));
  await page.keyboard.press('Control+V');
};

/** The panel names a problem, and the deploy waits for it. */
const hasProblem = async (page: Page) => {
  await editorStatus(page).locator('.ws-problem[data-tone="error"]:not([data-checking])').waitFor({ timeout: 25_000 });
  await pause(page, 1500);
};

const cloudFormationTab = (page: Page) => page.getByRole('tab', { name: /^CloudFormation$/ });
const fileTab = (page: Page) => page.getByRole('tab', { name: /^stacktape/ }).filter({ visible: true });

flow('Editing the YAML', SAAS, async (context) => {
  const { page, shoot } = context;
  await reviewOf(context)();
  await showFile(page);
  await shoot({
    title: 'The file, read to its end',
    note: 'They scrolled through stacktape.yml.',
    sizes: ['desktop'],
    editor: true
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shoot({
    title: 'The file, docs of a key',
    note: 'They pointed at (on a phone, tapped) the key “deletionProtection” of the database in stacktape.yml.',
    sizes: TWO,
    overlay: true,
    hover: true,
    reach: async () => {
      const key = page.locator('#config-file .view-line span', { hasText: /^\s*deletionProtection$/ }).first();
      await page.locator('#config-file .monaco-editor').first().hover();
      await page.mouse.wheel(0, -4000);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        // oxlint-disable-next-line no-await-in-loop -- the language service takes a moment to start
        await (isPhone(page) ? key.tap() : key.hover());
        // oxlint-disable-next-line no-await-in-loop -- as above
        const isShown = await page
          .locator('.monaco-hover:visible, .ws-docs:visible')
          .first()
          .waitFor({ timeout: 2500 })
          .then(
            () => true,
            () => false
          );
        if (isShown) return;
        // oxlint-disable-next-line no-await-in-loop -- as above
        if (!isPhone(page)) await page.mouse.move(0, 0);
      }
      throw new Error('No docs appeared.');
    }
  });
  await closeOverlay(page);
  await shoot({
    title: 'The file, suggestions open',
    note: 'They put the cursor on a new line in the database’s properties and pressed Ctrl+Space.',
    sizes: DESKTOP,
    overlay: true,
    hover: true,
    reach: async () => {
      await page
        .locator('#config-file .view-line', { hasText: 'deletionProtection' })
        .first()
        .click({ position: { x: 5, y: 8 } });
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Control+Space');
      await page.locator('.suggest-widget.visible').waitFor({ timeout: 10_000 });
      await pause(page, 800);
    }
  });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Z');
  await pause(page, 1500);
  await shoot({
    title: 'The file, edited by hand',
    note: 'They added a comment at the end of stacktape.yml.',
    reach: async () => {
      await typeAtEnd(page, '\n# tuned by hand\n');
      await editorStatus(page).getByRole('button', { name: 'Show changes' }).waitFor();
      await pause(page, 1500);
    }
  });
  await shoot({
    title: 'The file, what they changed',
    note: 'They pressed “Changes” in the line under the file.',
    sizes: TWO,
    reach: async () => {
      await editorStatus(page).getByRole('button', { name: 'Show changes' }).click();
      await page.locator('#config-file .monaco-diff-editor').waitFor();
      await pause(page, 800);
    }
  });
  await editorStatus(page)
    .getByRole('button', { name: 'Hide changes' })
    .click()
    .catch(() => {});
  await shoot({
    title: 'Settings while the file has hand edits',
    note: 'After editing the file by hand they opened the database: its settings write into the edited file.',
    sizes: TWO,
    reach: () => openResource(page, 'Postgres database')
  });
  await shoot({
    title: 'All resources while the file has hand edits',
    note: 'They closed the database again, with a hand-edited file.',
    sizes: TWO,
    reach: () => closeResource(page)
  });
  await shoot({
    title: 'The file, edits discarded',
    note: 'They pressed “Discard edits” in the line under the file.',
    sizes: TWO,
    viewportOnly: true,
    reach: async () => {
      await showFile(page);
      await editorStatus(page).getByRole('button', { name: 'Discard edits' }).click();
      await editorStatus(page).getByRole('button', { name: 'Undo' }).waitFor();
      await pause(page, 800);
    }
  });
  await editorStatus(page)
    .getByRole('button', { name: 'Undo' })
    .click()
    .catch(() => {});
  await shoot({
    title: 'The file, a key Stacktape does not know',
    note: 'They mistyped a property (“instanceSizee”) in stacktape.yml.',
    viewportOnly: true,
    reach: async () => {
      await showFile(page);
      await replaceAll(page, (text) => text.replace('instanceSize:', 'instanceSizee:'));
      await hasProblem(page);
    }
  });
  await shoot({
    title: 'The file, broken YAML',
    note: 'They left the file half-typed: it is no longer valid YAML.',
    reach: async () => {
      await replaceAll(page, (text) =>
        text.replace('resources:', 'resources: [').replaceAll('instanceSizee', 'instanceSize')
      );
      await hasProblem(page);
    }
  });
  await shoot({
    title: 'Review while the file is broken',
    note: 'The picture, the rows and the price are those of the last file that worked.',
    reach: () => showPicture(page)
  });
  await showFile(page);
  await shoot({
    title: 'CloudFormation while the file is broken',
    note: 'With the broken file they opened the CloudFormation tab.',
    viewportOnly: true,
    reach: async () => {
      await cloudFormationTab(page).click();
      await pause(page, 2000);
    }
  });
  await fileTab(page)
    .click()
    .catch(() => {});
  await shoot({
    title: 'The file, emptied',
    note: 'They deleted everything in the file.',
    sizes: TWO,
    viewportOnly: true,
    reach: async () => {
      await focusEditor(page);
      await inEditor(page, 'All');
      await page.keyboard.press('Delete');
      await pause(page, 2000);
    }
  });
});

flow('A problem in the YAML', SAAS, async (context) => {
  const { page, shoot } = context;
  await reviewOf(context)();
  await showFile(page);
  await shoot({
    title: 'The file, its problem shown',
    note: 'They mistyped a property (“instanceSizee”) in stacktape.yml and clicked the problem in the line under the file.',
    sizes: TWO,
    overlay: true,
    hover: true,
    reach: async () => {
      await replaceAll(page, (text) => text.replace('instanceSize:', 'instanceSizee:'));
      await editorStatus(page).locator('.ws-problem-go').click({ timeout: 15_000 });
      await pause(page, 600);
    }
  });
});

flow('Adding a resource by hand', SAAS, async (context) => {
  const { page, shoot } = context;
  await reviewOf(context)();
  await showFile(page);
  await shoot({
    title: 'A resource added by hand in the file',
    note: 'They typed a Redis cache and a function into stacktape.yml by hand: the picture and the price follow.',
    reach: async () => {
      await replaceAll(
        page,
        (text) =>
          `${text.trimEnd()}\n  cache:\n    type: redis\n    properties:\n      defaultUserPassword: $Secret('redis.password')\n      engine:\n        type: redis\n        properties:\n          instanceSize: cache.t4g.micro\n          version: '7.1'\n  seedDatabase:\n    type: function\n    properties:\n      packaging:\n        type: js-bundle\n        properties:\n          entryfilePath: lib/db/seed.ts\n`
      );
      await pause(page, 3500);
      await showPicture(page);
    }
  });
  await shoot({
    title: 'Redis, its settings',
    note: 'They opened the Redis cache they had just typed into the file.',
    sizes: TWO,
    reach: () => openResource(page, 'Redis')
  });
  await shootDetails(context, 'Redis');
  await shoot({
    title: 'Function, its settings',
    note: 'They opened the Lambda function they had just typed into the file.',
    sizes: TWO,
    reach: async () => {
      await closeResource(page);
      await page.locator('.rv-items .rv-row-toggle', { hasText: /function|seedDatabase/i }).click();
      await pause(page, 400);
    }
  });
  await shootDetails(context, 'Function');
  await shoot({
    title: 'CloudFormation could not be compiled',
    note: 'They typed a resource of a type that does not exist, then opened the CloudFormation tab.',
    sizes: TWO,
    viewportOnly: true,
    reach: async () => {
      await showFile(page);
      await replaceAll(page, (text) => text.replace('type: redis', 'type: redis-cache'));
      await hasProblem(page);
      await cloudFormationTab(page).click();
      await pause(page, 1500);
    }
  });
  await shoot({
    title: 'Review with a resource it does not know',
    note: 'The picture while the file names a resource type that does not exist.',
    sizes: TWO,
    viewportOnly: true,
    reach: async () => {
      await fileTab(page).click();
      await showPicture(page);
    }
  });
});

flow('Editing the TypeScript', SAAS, async (context) => {
  const { page, shoot } = context;
  await reviewOf(context)();
  await showFile(page);
  await shoot({
    title: 'The file in TypeScript',
    note: 'They switched the file from YAML to TypeScript.',
    reach: async () => {
      await page.getByRole('tab', { name: /^(TypeScript|TS)$/ }).click();
      await page.locator('#config-file .view-lines', { hasText: 'defineConfig' }).waitFor({ timeout: 20_000 });
      await pause(page, 2500);
    }
  });
  const editor = page.locator('#config-file .monaco-editor').first();
  const replaceLine = async (line: string, text: string) => {
    if (isPhone(page)) {
      // The editor draws only the lines in view, and a phone's first view ends before this one.
      await focusEditor(page);
      await inEditor(page, 'Start');
      for (let down = 0; down < 24; down += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one key after another
        await page.keyboard.press('ArrowDown');
      }
      await pause(page, 300);
    }
    await editor.locator('.view-line', { hasText: line }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.insertText(text);
  };
  await shoot({
    title: 'The TypeScript edited by hand',
    note: 'They turned off deletionProtection in stacktape.ts.',
    sizes: TWO,
    reach: async () => {
      await replaceLine('deletionProtection', 'deletionProtection: false,');
      await editorStatus(page).getByRole('button', { name: 'Show changes' }).waitFor();
      await pause(page, 3000);
    }
  });
  await shoot({
    title: 'Settings while the TypeScript has edits',
    note: 'With hand edits in stacktape.ts they opened the database: its settings write into their code.',
    sizes: TWO,
    viewportOnly: true,
    reach: () => openResource(page, 'Postgres database')
  });
  await shoot({
    title: 'The TypeScript with a type error',
    note: 'They wrote a value of the wrong type in stacktape.ts.',
    sizes: TWO,
    viewportOnly: true,
    reach: async () => {
      await closeResource(page);
      await showFile(page);
      await replaceLine('deletionProtection', "deletionProtection: 'no',");
      await hasProblem(page);
      await pause(page, 1500);
    }
  });
  await shoot({
    title: 'The TypeScript that does not run',
    note: 'They left stacktape.ts half-typed, so it cannot be run.',
    sizes: TWO,
    viewportOnly: true,
    reach: async () => {
      await replaceLine('deletionProtection', 'deletionProtection: (');
      await hasProblem(page);
      await pause(page, 1500);
    }
  });
});

flow('The CloudFormation view', SAAS, async (context) => {
  const { page, shoot } = context;
  await reviewOf(context)();
  await showFile(page);
  const tab = cloudFormationTab(page);
  const select = page.locator('#config-file .ws-cf-select').filter({ visible: true });
  const release = await holdRequest(page, '/api/template');
  await shoot({
    title: 'CloudFormation, being compiled',
    note: 'They opened the CloudFormation tab; compiling takes a second or two.',
    sizes: TWO,
    viewportOnly: true,
    moving: true,
    reach: async () => {
      await tab.click();
      await pause(page, 600);
    }
  });
  release();
  await shoot({
    title: 'CloudFormation, the whole template',
    note: 'The CloudFormation template the file compiles to.',
    reach: async () => {
      await select.waitFor({ timeout: 30_000 });
      await page.locator('#config-file .ws-cf-body .view-line').first().waitFor();
      await pause(page, 800);
    }
  });
  await shoot({
    title: 'CloudFormation, its menu open',
    note: 'They opened the select that narrows the template to one resource.',
    sizes: TWO,
    overlay: true,
    reach: () => openSelect(page, select)
  });
  await shoot({
    title: 'CloudFormation, one resource',
    note: 'They narrowed the template to what the Postgres database creates.',
    sizes: TWO,
    viewportOnly: true,
    reach: async () => {
      await pick(page, /mainDatabase/);
      await pause(page, 800);
    }
  });
  await shoot({
    title: 'The file copied',
    note: 'They pressed the copy button at the top of the file panel.',
    sizes: DESKTOP,
    viewportOnly: true,
    hover: true,
    reach: async () => {
      await page
        .context()
        .grantPermissions(['clipboard-write'])
        .catch(() => {});
      await page.locator('.ws-editor-icon-button').click();
      await pause(page, 200);
    }
  });
});

// ── Other projects ──────────────────────────────────────────────────────────────────────────────

flow('A Remix app with SQLite, from Fly.io', { project: 'epic-stack', ...NEWCOMER }, async (context) => {
  const { page, shoot } = context;
  await shoot({
    title: 'Review of a Remix app with SQLite',
    note: 'The Epic Stack: an Express and Remix app with a SQLite file, uploads, and a Fly.io config in the repository.',
    reach: reviewOf(context)
  });
  await shoot({
    title: 'The SQLite decision, explained',
    note: 'Stacktape decided to keep their SQLite file on a disk. They opened the help mark of that decision.',
    sizes: TWO,
    overlay: true,
    hover: true,
    reach: () => openTooltip(page, helpOf(choiceRow(page, 'Keep SQLite')))
  });
  await closeOverlay(page);
  const choice = choiceRow(page, 'Keep SQLite').locator('label');
  await shoot({
    title: 'The SQLite decision, what Yes means',
    note: 'They pointed at “Yes”.',
    sizes: DESKTOP,
    overlay: true,
    hover: true,
    reach: () => openTooltip(page, choice.first().locator('.rv-option-line > *').first())
  });
  await closeOverlay(page);
  await shoot({
    title: 'The SQLite decision, what No means',
    note: 'They pointed at “No, reset on deploy”.',
    sizes: DESKTOP,
    overlay: true,
    hover: true,
    reach: () => openTooltip(page, choice.last().locator('.rv-option-line > *').first())
  });
  await closeOverlay(page);
  await shootChange(context, {
    title: 'The SQLite decision, changed',
    note: 'They chose “No, reset on deploy”: the disk goes away.',
    reach: () => choice.last().click()
  });
  await choice.first().click();
  await afterChange(page);
  await shoot({
    title: 'Express service, its settings',
    note: 'They clicked the Express service’s row.',
    reach: () => openResource(page, 'Express service')
  });
  await page
    .locator('.rv-more')
    .click()
    .catch(() => {});
  await shootDetails(context, 'Express service');
  await shootChange(context, {
    title: 'Express service, a bigger size',
    note: 'They chose a bigger CPU and memory size.',
    sizes: DESKTOP,
    reach: () => page.locator('.rv-sizes label.stp-ui-radio').nth(2).click()
  });
  await shoot({
    title: 'SQLite disk, its settings',
    note: 'They clicked the disk’s row.',
    sizes: TWO,
    reach: () => openResource(page, 'SQLite data disk')
  });
  await shootDetails(context, 'SQLite disk');
  await shoot({
    title: 'Storage bucket, its settings',
    note: 'They clicked the storage bucket’s row.',
    sizes: TWO,
    reach: () => openResource(page, 'Storage bucket')
  });
  await shootDetails(context, 'Storage bucket');
});

flow(
  'A Python API with a React frontend',
  { project: 'full-stack-fastapi', account: 'signed-out', agents: ['codex'] },
  async (context) => {
    const { page, shoot } = context;
    await shoot({
      title: 'Review of a Python API with a React frontend',
      note: 'The FastAPI full-stack template: an API, a website and a Postgres database in a private network.',
      reach: reviewOf(context)
    });
    await shoot({
      title: 'The Dockerfile decision, explained',
      note: 'Stacktape decided to package the API itself rather than with their Dockerfile. They opened the help mark of that decision.',
      sizes: TWO,
      overlay: true,
      hover: true,
      reach: () => openTooltip(page, helpOf(choiceRow(page, 'Build backend')))
    });
    await closeOverlay(page);
    await shootChange(context, {
      title: 'The Dockerfile decision, changed',
      note: 'They chose “Your Dockerfile”.',
      reach: () => page.locator('.rv-choice label', { hasText: 'Your Dockerfile' }).click()
    });
    for (const [label, sizes] of [
      ['FastAPI service', TWO],
      ['Database access server', ['desktop', 'narrow', 'phone']],
      ['React site', ['desktop', 'narrow', 'phone']]
    ] as const) {
      /* oxlint-disable no-await-in-loop -- one picture after another */
      await shoot({
        title: `${label}, its settings`,
        note: `They clicked the row “${label}”.`,
        sizes,
        reach: () => openResource(page, label)
      });
      if (label === 'FastAPI service') {
        await shootChange(context, {
          title: 'FastAPI service, more copies',
          note: 'They chose 2 for “Copies always running” of the API.',
          reach: () => settingRow(page, 'Copies always running').first().getByRole('tab').nth(1).click()
        });
      } else {
        await shootDetails(context, label);
      }
      /* oxlint-enable no-await-in-loop */
    }
    await shoot({
      title: 'Private Postgres database, its settings',
      note: 'They clicked the database’s row; it is in a private network from the start.',
      sizes: DESKTOP,
      reach: () => openResource(page, 'Postgres database')
    });
  }
);

flow(
  'A Go API with brokers Stacktape does not create',
  { project: 'go-clean-template', account: 'signed-out', agents: [] },
  async (context) => {
    const { page, shoot } = context;
    await shoot({
      title: 'Review of a Go API with RabbitMQ and NATS',
      note: 'Analyzed without AI. The app also needs RabbitMQ and NATS, which Stacktape does not create.',
      reach: reviewOf(context)
    });
    for (const name of ['RabbitMQ', 'NATS']) {
      /* oxlint-disable no-await-in-loop -- one picture after another */
      await shoot({
        title: `Not created, what to do about ${name}`,
        note: `They opened the help mark beside ${name} under “Not created by Stacktape”.`,
        sizes: TWO,
        overlay: true,
        hover: true,
        reach: () => openTooltip(page, page.getByRole('button', { name: `About ${name}` }))
      });
      await closeOverlay(page);
      /* oxlint-enable no-await-in-loop */
    }
  }
);

flow('A project with a compose file', { project: 'compose-app', ...NEWCOMER }, async (context) => {
  const { page, shoot } = context;
  await shoot({
    title: 'Review of a web app, a worker and Redis',
    note: 'A project with a compose file: an Express app, a background worker, Postgres and Redis.',
    reach: reviewOf(context)
  });
  for (const name of await page.locator('.rv-items .rv-row-toggle strong').allInnerTexts()) {
    if (!/worker|redis/i.test(name)) continue;
    // oxlint-disable-next-line no-await-in-loop -- one picture after another
    await shoot({
      title: `Compose app, the settings of ${name}`,
      note: `They clicked the row “${name}”.`,
      sizes: TWO,
      reach: () => openResource(page, name)
    });
  }
});

const cite = (file: string, line: number, quote: string) => [{ file, line, quote }];
const open = { blocksDeploy: false, source: 'probe' } as const;

flow(
  'A project with many decisions',
  {
    project: 'compose-app',
    ...NEWCOMER,
    uncertainties: [
      {
        ...open,
        id: 'db',
        kind: 'external-database-disposition',
        dependencyName: 'mainDatabase',
        dependencyKind: 'postgres',
        provider: 'neon',
        basis: 'connection-string',
        recommended: 'create-new',
        evidence: cite('.env.example', 1, 'DATABASE_URL=')
      },
      {
        ...open,
        id: 'uploads',
        kind: 'local-filesystem-writes',
        serviceName: 'web',
        paths: ['uploads/'],
        purpose: 'uploads',
        recommended: 'object-storage',
        evidence: []
      },
      {
        ...open,
        id: 'worker-intent',
        kind: 'service-deployment-intent',
        serviceName: 'worker',
        recommended: 'deploy',
        evidence: []
      },
      {
        ...open,
        id: 'migrations',
        kind: 'migration-timing-unknown',
        serviceName: 'web',
        command: 'npx prisma migrate deploy',
        recommended: 'deploy-hook',
        evidence: []
      },
      {
        ...open,
        id: 'env',
        kind: 'environment-variable-timing',
        serviceName: 'web',
        environmentVariableName: 'PUBLIC_API_URL',
        recommended: 'runtime',
        evidence: []
      },
      {
        ...open,
        id: 'cache-claim',
        kind: 'unconfirmed-claim',
        subject: 'dependency:cache',
        claimedValue: 'redis',
        reason: 'single-weak-source',
        recommended: 'accept',
        evidence: []
      },
      {
        ...open,
        id: 'start',
        kind: 'command-unknown',
        serviceName: 'web',
        command: 'start',
        suggestions: ['node server.js', 'npm run start:prod'],
        evidence: []
      },
      {
        ...open,
        id: 'conflict',
        kind: 'conflicting-observation',
        subject: 'service:web',
        field: 'port',
        probeValue: '3000',
        agentValue: '8080',
        recommended: 'probe',
        evidence: []
      },
      {
        ...open,
        id: 'schedule',
        kind: 'schedule-unknown',
        serviceName: 'worker',
        suggestions: ['rate(1 hour)', 'rate(1 day)'],
        evidence: []
      },
      {
        ...open,
        id: 'target',
        kind: 'cross-service-target-unknown',
        serviceName: 'worker',
        environmentVariableName: 'INTERNAL_API_URL',
        candidateServiceNames: ['web'],
        evidence: []
      },
      {
        ...open,
        id: 'engine',
        kind: 'database-engine-ambiguous',
        environmentVariableName: 'DATABASE_URL',
        candidates: ['postgres', 'mysql'],
        recommended: 'postgres',
        evidence: []
      }
    ]
  },
  async (context) => {
    const { page, shoot } = context;
    await shoot({
      title: 'Review with many decisions made for them',
      note: 'A messier repository (uploads to disk, migrations, a database on Neon, a worker that may not belong): Stacktape decided each and lists them under “Choices for this app”.',
      reach: reviewOf(context)
    });
    const help = page.locator('.rv-choice-name .w-info');
    /* oxlint-disable no-await-in-loop -- one picture after another */
    for (let index = 0; index < (await help.count()); index += 1) {
      const name = (
        await page
          .locator('.rv-choice-name', { has: page.locator('.w-info') })
          .nth(index)
          .innerText()
      ).trim();
      await shoot({
        title: `Decisions, what ${name} means`,
        note: `Under “Choices for this app”, they opened the help mark beside “${name}”.`,
        sizes: TWO,
        overlay: true,
        hover: true,
        reach: () => openTooltip(page, help.nth(index))
      });
      await closeOverlay(page);
    }
    /* oxlint-enable no-await-in-loop */
  }
);

flow(
  'A database that already runs on Neon',
  {
    project: 'saas-starter',
    ...NEWCOMER,
    uncertainties: [
      {
        ...open,
        id: 'db',
        kind: 'external-database-disposition',
        dependencyName: 'mainDatabase',
        dependencyKind: 'postgres',
        provider: 'neon',
        basis: 'connection-string',
        recommended: 'point-at-existing',
        evidence: cite('.env.example', 1, 'POSTGRES_URL=')
      }
    ]
  },
  async (context) => {
    const { page, shoot } = context;
    await shoot({
      title: 'Review keeping a Neon database',
      note: 'Their app already uses a Postgres database on Neon: Stacktape keeps it and creates none.',
      reach: reviewOf(context)
    });
    await shootChange(context, {
      title: 'Review, a new database instead of Neon',
      note: 'They chose to create a new database on AWS instead of keeping the Neon one.',
      reach: async () => {
        await choiceRow(page, 'Existing database')
          .locator('label', { hasText: /Create new/ })
          .click();
      }
    });
  }
);

// ── The world ───────────────────────────────────────────────────────────────────────────────────

flow('Prices unavailable', { ...SAAS, price: false }, async (context) => {
  const { page, shoot } = context;
  await shoot({
    title: 'Review without prices',
    note: 'Stacktape could not estimate any price for this project (prices ship with the CLI, so this is rare).',
    reach: async () => {
      await reviewOf(context)();
      await page.getByText('Estimate unavailable').first().waitFor({ timeout: 20_000 });
    }
  });
  await shoot({
    title: 'Database settings without prices',
    note: 'Prices unavailable; they opened the database.',
    sizes: TWO,
    reach: () => openResource(page, 'Postgres database')
  });
});

flow(
  'A long project name',
  {
    project: 'full-stack-fastapi',
    ...NEWCOMER,
    projectName: 'acme-customer-portal-backend-services'
  },
  async (context) => {
    await context.shoot({
      title: 'Review with a long project name',
      note: 'The project is called acme-customer-portal-backend-services.',
      viewportOnly: true,
      reach: reviewOf(context)
    });
  }
);

flow(
  'A project that already has a config',
  { project: 'saas-starter', account: 'signed-in', existingConfig: true, target: 'updateable' },
  async (context) => {
    await context.shoot({
      title: 'Review on a project that already has a config',
      note: 'The project already has a stacktape.yml: the wizard writes a new file beside it and leaves theirs alone.',
      reach: reviewOf(context)
    });
  }
);

flow('Review: something goes wrong', SAAS, async (context) => {
  const { page, shoot } = context;
  await reviewOf(context)();
  for (const [path, title, note, act] of [
    [
      '/api/write',
      'the file could not be saved',
      'They pressed “Save and continue” and the file could not be written to disk.',
      () => continueButton(page).click()
    ],
    [
      '/api/region',
      'the region could not be changed',
      'They changed the region and the CLI refused.',
      async () => {
        await openSelect(page, page.getByRole('combobox', { name: 'Region' }));
        await pick(page, /us-east-1/);
      }
    ],
    [
      '/api/setting',
      'a setting could not be applied',
      'They changed the database’s size and the CLI refused.',
      async () => {
        await openResource(page, 'Postgres database');
        await radio(page, /db\.t4g\.medium/).click();
      }
    ]
  ] as const) {
    /* oxlint-disable no-await-in-loop -- one picture after another */
    const undo = await failRequest(page, path);
    await shoot({
      title: `Review, ${title}`,
      note,
      sizes: path === '/api/write' ? ['desktop', 'narrow', 'phone'] : TWO,
      viewportOnly: true,
      reach: async () => {
        await act();
        await page.locator('.w-notice').waitFor();
        await pause(page, 500);
      }
    });
    await undo();
    /* oxlint-enable no-await-in-loop */
  }
});

flow('Review: the CLI stops', SAAS, async (context) => {
  const { page, shoot } = context;
  const wizard = await context.start();
  await toReview(page);
  const release = await holdRequest(page, '/api/write');
  await shoot({
    title: 'Review, Continue pressed',
    note: 'They pressed “Save and continue”; the file is being written (normally a fraction of a second).',
    sizes: TWO,
    moving: true,
    reach: async () => {
      await continueButton(page).click();
      await pause(page, 400);
    }
  });
  release();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page
    .getByRole('heading', { level: 1, name: /deploy/i })
    .waitFor()
    .catch(() => {});
  await page
    .getByRole('navigation', { name: 'Wizard steps' })
    .getByRole('button', { name: /Review/ })
    .click()
    .catch(() => {});
  await shoot({
    title: 'Review, opened again from Deploy',
    note: 'They continued to Deploy, then clicked Review in the header to come back.',
    viewportOnly: true,
    reach: () => page.locator('.rv-row-toggle').first().waitFor()
  });
  await shoot({
    title: 'Review, the CLI stopped',
    note: 'They pressed Ctrl+C in the terminal while on Review.',
    viewportOnly: true,
    reach: async () => {
      await wizard.stop();
      await page.locator('.w-stopped').waitFor({ timeout: 20_000 });
    }
  });
});
