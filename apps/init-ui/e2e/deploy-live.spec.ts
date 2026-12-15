import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './fixtures';
import { pressDeploy, readyToDeploy, toDeploy } from './sweep/deploy-walk';

/**
 * The Deploy and Live screens hold still: opening a part adds content below its head and moves nothing above or
 * beside it, and nothing opens by itself with an animation.
 */

// Playwright hides the scrollbars of a headless Chromium. Shown, they take room as on Windows and Linux, which is
// where a scrollbar that comes in makes the page narrower.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const STEADY_PARTS = [
  '.w-top-inner',
  'h1',
  '.w-run-head',
  '.r-run.is-live > .w-pane',
  'section[aria-label="Live"]',
  '.w-next-row',
  '.w-manage-head',
  '.w-check-head',
  '.w-deploy-side'
].join(', ');

type Box = { x: number; y: number; width: number };

/** Where every part that should hold still is, in page coordinates, by an id written on it the first time. */
const steadyParts = (page: Page) =>
  page.evaluate((selector) => {
    const boxes: Record<string, { x: number; y: number; width: number }> = {};
    for (const [index, element] of [...document.querySelectorAll<HTMLElement>(selector)].entries()) {
      const { x, y, width, height } = element.getBoundingClientRect();
      if (height === 0) continue;
      element.dataset.steady ??= `${element.tagName.toLowerCase()}.${element.className.split(' ')[0]}#${index}`;
      boxes[element.dataset.steady] = { x, y: y + window.scrollY, width };
    }
    return boxes;
  }, STEADY_PARTS);

/**
 * Opens and closes a part, and checks while it moves and after that every part above its control, or beside it, is
 * where it was to the pixel.
 */
const expectOpensInPlace = async (page: Page, toggle: Locator) => {
  await toggle.scrollIntoViewIfNeeded();
  const controlTop = (await toggle.boundingBox())!.y + (await page.evaluate(() => window.scrollY));
  const before = await steadyParts(page);
  const above = Object.entries(before).filter(([, box]) => box.y < controlTop);
  expect(above.length).toBeGreaterThan(0);
  const name = await toggle.textContent();
  for (const step of ['open', 'close']) {
    // oxlint-disable-next-line no-await-in-loop -- one click after the other
    await toggle.click();
    for (let frame = 0; frame < 8; frame += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sampled while it opens
      await page.waitForTimeout(50);
      // oxlint-disable-next-line no-await-in-loop
      const now = await steadyParts(page);
      const moved = above.filter(([key, box]) => {
        const at = now[key] as Box | undefined;
        return at === undefined || at.x !== box.x || at.y !== box.y || at.width !== box.width;
      });
      expect(
        moved.map(([key]) => key),
        `${step} "${name}" moved what is above it`
      ).toEqual([]);
    }
  }
};

const liveRows = (page: Page) => page.locator('.w-next.is-quiet > .w-next-row');

test('Live: opening the steps, the delete command or a secret moves nothing above it, and a secret that can wait is the quiet last row', async ({
  page,
  startWizard
}) => {
  test.setTimeout(90_000);
  // The owner's window: the Live page fits it until the deploy's steps open.
  await page.setViewportSize({ width: 2560, height: 1305 });
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', gitHost: 'github' });
  await page.goto(wizard.url);
  await toDeploy(page);
  // The webhook secret is left out by the wizard; the person skips the Stripe key on top.
  await page.getByRole('button', { name: 'Skip STRIPE_SECRET_KEY' }).click();
  await expect(page.getByRole('button', { name: 'Add STRIPE_SECRET_KEY' })).toBeVisible();
  await readyToDeploy(page);
  await pressDeploy(page);
  await expect(page.getByRole('region', { name: 'Live' })).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(800);

  // A secret the person skipped asks for it with a button; one the Deploy step said can wait comes last, with its
  // reason, and opens from a quiet disclosure.
  const skipped = liveRows(page).filter({ hasText: 'Skipped secret' });
  await expect(skipped).toContainText("STRIPE_SECRET_KEY isn't saved in AWS.");
  await expect(skipped.locator('.stp-ui-button', { hasText: 'How to add it' })).toBeVisible();
  const later = liveRows(page).last();
  await expect(later).toContainText('Add when you need it');
  await expect(later).toContainText('STRIPE_WEBHOOK_SECRET Only webhooks need this.');
  await expect(later).not.toContainText('Skipped');
  await expect(later.locator('.stp-ui-button')).toHaveCount(0);
  await expect(liveRows(page).filter({ hasText: 'STRIPE_WEBHOOK_SECRET' })).toHaveCount(1);
  await later.getByRole('button', { name: 'How to add it' }).click();
  await expect(later).toContainText("STRIPE_WEBHOOK_SECRET: $Secret('stripe_webhook_secret')");
  await later.getByRole('button', { name: 'How to add it' }).click();

  const fits = await page.evaluate(
    () => document.documentElement.scrollHeight <= document.documentElement.clientHeight
  );
  expect(fits, 'the Live page fits the window before anything opens, so a scrollbar would come in').toBe(true);
  await expectOpensInPlace(page, page.getByRole('button', { name: 'View steps and log' }));
  await expectOpensInPlace(page, skipped.getByRole('button', { name: 'How to add it' }));
  await expectOpensInPlace(page, later.getByRole('button', { name: 'How to add it' }));
  await expectOpensInPlace(page, page.getByRole('button', { name: /^Delete (command|steps)$/ }));
});

test('Deploy: every part that opens moves nothing above it', async ({ page, startWizard }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 2560, height: 1305 });
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', gitHost: 'github' });
  await page.goto(wizard.url);
  await toDeploy(page);
  await page.waitForTimeout(800);
  const toggles = await page.locator('button[aria-expanded]').filter({ visible: true }).all();
  expect(toggles.length).toBeGreaterThan(2);
  for (const toggle of toggles) {
    // oxlint-disable-next-line no-await-in-loop -- one part after another
    await expectOpensInPlace(page, toggle);
  }
});

/**
 * Notes, on every load of the page, the Secrets section's height in each frame of the Deploy page's first 600 ms on
 * screen. A new Deploy page (a reload, or coming back from Review) starts a new record.
 */
const recordSecretsOnArrival = (page: Page) =>
  page.addInitScript(() => {
    const record = window as unknown as { secretsHeights?: number[]; secretsOpen?: boolean };
    let shown: Element | null = null;
    let shownAt = 0;
    const frame = () => {
      const deploy = document.querySelector('.w-deploy');
      if (deploy !== shown) {
        shown = deploy;
        shownAt = 0;
        record.secretsHeights = [];
      }
      if (deploy !== null && getComputedStyle(deploy).visibility === 'visible') {
        const now = performance.now();
        if (shownAt === 0) shownAt = now;
        const section = document.getElementById('deploy-secrets');
        if (now - shownAt <= 600 && section !== null) {
          record.secretsHeights!.push(Math.round(section.getBoundingClientRect().height));
          record.secretsOpen = section.classList.contains('is-open');
        }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });

const expectSecretsStill = async (page: Page, when: string) => {
  await page.locator('#deploy-secrets').waitFor();
  await page.waitForTimeout(900);
  const { heights, isOpen } = await page.evaluate(() => {
    const record = window as unknown as { secretsHeights?: number[]; secretsOpen?: boolean };
    return { heights: record.secretsHeights ?? [], isOpen: record.secretsOpen };
  });
  expect(heights.length, `frames recorded ${when}`).toBeGreaterThan(10);
  expect(isOpen, `Secrets is open ${when}`).toBe(true);
  expect(new Set(heights).size, `Secrets' height in the first 600 ms ${when}: ${heights.join(', ')}`).toBe(1);
};

test('Deploy: Secrets is open from the first frame the page shows, with no animation, also after a reload and on coming back', async ({
  page,
  startWizard
}) => {
  test.setTimeout(60_000);
  await recordSecretsOnArrival(page);
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await toDeploy(page);
  await expectSecretsStill(page, 'from Review');

  await page.reload();
  await expectSecretsStill(page, 'after a reload');

  await page
    .getByRole('navigation', { name: 'Wizard steps' })
    .getByRole('button', { name: /^Review/ })
    .click();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expectSecretsStill(page, 'on coming back from Review');

  // A change the person makes still moves: "Close" folds it over a few frames.
  const content = page.locator('#deploy-secrets-content');
  await page.getByRole('button', { name: 'Close secrets' }).click();
  const heights: number[] = [];
  for (let frame = 0; frame < 6; frame += 1) {
    // oxlint-disable-next-line no-await-in-loop -- sampled while it closes
    heights.push((await content.boundingBox())?.height ?? 0);
    // oxlint-disable-next-line no-await-in-loop
    await page.waitForTimeout(30);
  }
  expect(
    heights.some((height) => height > 0 && height < heights[0]!),
    `closing heights ${heights.join(', ')}`
  ).toBe(true);
});
