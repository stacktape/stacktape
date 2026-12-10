import type { Locator, Page } from '@playwright/test';

/** Moves that more than one flow of the sweep makes through the wizard. */

export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600;

export const pause = (page: Page, ms: number) => page.waitForTimeout(ms);

export const tooltip = (page: Page) => page.locator('.stp-ui-tooltip');

/** Closes an open tooltip or menu without touching anything under it. */
export const closeOverlay = async (page: Page) => {
  await page.keyboard.press('Escape');
  if (!isPhone(page)) await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
};

/** Opens the tooltip of what is under the pointer, or under the finger on a phone. */
export const openTooltip = async (page: Page, target: Locator) => {
  await target.scrollIntoViewIfNeeded();
  const point = () => (isPhone(page) ? target.tap() : target.hover());
  await point();
  const shown = tooltip(page).first();
  try {
    await shown.waitFor({ timeout: 2500 });
  } catch {
    // The page was still scrolling under the finger. Once more, from nothing pointed at.
    await page.mouse.move(2, 2);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await point();
    await shown.waitFor({ timeout: 2500 });
  }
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
  await skipButton(page).click({ timeout: 20_000 });
  await page.locator('.rv-row').first().waitFor({ timeout: 15_000 });
  await page
    .locator('.rv-row .rv-price')
    .first()
    .waitFor({ timeout: 4000 })
    .catch(() => {});
  await pause(page, 1500);
};

/** The status line under the configuration file. */
export const editorStatus = (page: Page) => page.locator('#config-file .ws-editor-status');

/** On a phone, or any stacked page, Review shows the picture or the file: this brings the file to the front. */
export const showFile = async (page: Page) => {
  const tab = page.locator('.ws-switch').getByRole('tab', { name: /stacktape/ });
  if (await tab.isVisible()) await tab.click();
  await page.locator('#config-file .monaco-editor .view-line').first().waitFor({ timeout: 15_000 });
};

export const showPicture = async (page: Page) => {
  const tab = page.locator('.ws-switch').getByRole('tab', { name: 'Architecture' });
  if (await tab.isVisible()) await tab.click();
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
