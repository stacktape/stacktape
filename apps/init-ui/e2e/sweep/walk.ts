import type { Locator, Page } from '@playwright/test';

/** Moves that more than one flow of the sweep makes through the wizard. */

export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600;

export const pause = (page: Page, ms: number) => page.waitForTimeout(ms);

export const tooltip = (page: Page) => page.locator('.stp-ui-tooltip');

/** Closes an open tooltip or menu without touching anything under it. */
export const closeOverlay = async (page: Page) => {
  await page.mouse.move(0, 0);
  await page.keyboard.press('Escape');
  /* oxlint-disable no-await-in-loop -- each Escape hides one tooltip */
  for (let left = 3; left > 0; left -= 1) {
    if ((await tooltip(page).count()) === 0) break;
    await page.keyboard.press('Escape');
  }
  /* oxlint-enable no-await-in-loop */
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
};

/**
 * Opens the tooltip of what is under the pointer. On a phone, as a tap on an iPhone does it: the page hears the pointer
 * arrive, and the button does not take focus. (A tap in Android's Chrome focuses it, and the tooltip then stays shut:
 * `showsForThisFocus` in ui-react's Tooltip. Tapping here would photograph nothing.)
 */
export const openTooltip = async (page: Page, target: Locator) => {
  // Unlike Playwright's own, this keeps it clear of the bottom bar (`scroll-padding`).
  await target.evaluate((element) => element.scrollIntoView({ block: 'nearest' }));
  if (isPhone(page)) await page.mouse.move(0, 0);
  await (isPhone(page) ? target.dispatchEvent('mouseenter') : target.hover());
  await tooltip(page).first().waitFor({ timeout: 4000 });
};

/** Opens a ui-react select and waits for its options. */
export const openSelect = async (page: Page, select: Locator) => {
  await select.scrollIntoViewIfNeeded();
  await select.click();
  await page.getByRole('option').first().waitFor({ timeout: 4000 });
};

export const pick = (page: Page, name: RegExp) => page.getByRole('option', { name }).first().click();

export const analyzeButton = (page: Page) => page.getByRole('button', { name: 'Analyze my project' });

export const skipButton = (page: Page) => page.getByRole('button', { name: /^Skip/ });

/** Analyzes and skips the telling, to Review with its prices. */
export const toReview = async (page: Page) => {
  await analyzeButton(page).click();
  // On a busy machine the telling can end before the click.
  await skipButton(page)
    .click({ timeout: 10_000 })
    .catch(() => {});
  await page.locator('.rv-scope').waitFor({ timeout: 15_000 });
  await page
    .locator('.rv-parts .rv-price')
    .first()
    .waitFor({ timeout: 4000 })
    .catch(() => {});
  await pause(page, 1500);
};

/** The status line under the configuration file. */
export const editorStatus = (page: Page) => page.locator('#config-file .ws-editor-status');

/** Review's panel opens on the settings: this brings the file to the front. */
export const showFile = async (page: Page) => {
  await page
    .locator('.rv-tabs')
    .getByRole('tab', { name: /stacktape|Configuration/ })
    .click();
  await page.locator('#config-file .monaco-editor .view-line').first().waitFor({ timeout: 15_000 });
};

/** The picture is always on the page; beside it, this opens the settings again. */
export const showPicture = async (page: Page) => {
  await page
    .locator('.rv-tabs')
    .getByRole('tab', { name: /^(Overview|Settings)/ })
    .click();
};

/** Answers a request the page makes with a failure, until undone. */
export const failRequest = async (page: Page, path: string, body: unknown = {}) => {
  const url = `**${path}`;
  await page.route(url, (route) => route.fulfill({ status: 500, json: body }));
  return () => page.unroute(url);
};

/** Holds a request the page makes, until released. */
export const holdRequest = async (page: Page, path: string) => {
  const url = `**${path}`;
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    await released;
    await route.continue().catch(() => {});
  });
  return release;
};
