/** The way through the wizard that the Deploy and Deploying captures share. */

import type { Locator, Page } from '@playwright/test';
import type { FlowContext } from './shoot';

/** From the first screen to Review, with the analysis's animation skipped. */
export const toReview = async (page: Page) => {
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page
    .getByRole('button', { name: /^Skip/ })
    .click({ timeout: 15_000 })
    .catch(() => {});
  await page.getByRole('heading', { name: / on AWS$/ }).waitFor({ timeout: 15_000 });
};

export const continueToDeploy = async (page: Page) => {
  await page.getByRole('button', { name: 'Continue to deploy' }).click();
  await page.locator('.w-deploy').waitFor({ timeout: 15_000 });
};

/** The check of where it deploys has answered. */
export const targetChecked = (page: Page) => page.locator('#deploy-aws:not(.is-checking)').waitFor({ timeout: 12_000 });

export const toDeploy = async (page: Page) => {
  await toReview(page);
  await continueToDeploy(page);
  await targetChecked(page);
};

/** The visible Deploy button: in the summary beside the list, or in the bar. */
export const deployButton = (page: Page) =>
  page
    .getByRole('button', { name: /^Deploy to / })
    .filter({ visible: true })
    .first();

/** The ui-react radio hides its input; its label is what gets clicked. */
export const choose = (page: Page, name: RegExp) => page.locator('label.stp-ui-radio', { hasText: name }).click();

/** The page says nothing is left to do. On a wide screen the bar that says so is hidden behind the summary. */
export const isReady = (page: Page) => page.locator('.w-bar.is-ready').waitFor({ state: 'attached', timeout: 12_000 });

/** The link (on a phone, the button) to the next thing to do. */
export const nextAction = (page: Page) =>
  page.locator('.w-bar-next-button, .w-bar-next button').filter({ visible: true }).first();

/** Does what is left on the Deploy step: the secrets are already in AWS, the migration is run by hand. */
export const readyToDeploy = async (page: Page) => {
  const saved = page.getByRole('button', { name: 'I already saved these in AWS' });
  if (await saved.isVisible()) await saved.click();
  const self = page.locator('label.stp-ui-radio', { hasText: 'I run it myself' });
  await page.waitForTimeout(500);
  if (await self.isVisible()) await self.click();
  await isReady(page);
};

/** From the first screen to a click on Deploy. */
export const deployFromStart = async (page: Page) => {
  await toDeploy(page);
  await readyToDeploy(page);
  await deployButton(page).click();
};

/** Opens a tooltip. */
export const openTip = async ({ page }: FlowContext, trigger: Locator) => {
  await trigger.scrollIntoViewIfNeeded();
  // Not `tap` on a phone either: the browser still has the mouse of the last click somewhere else, and sends it back
  // there right after the tap, which closes the help again. On a real phone a tap opens it and it stays.
  await trigger.hover();
  await page.locator('.stp-ui-tooltip').first().waitFor({ timeout: 3_000 });
};

export const closeTip = async ({ page }: FlowContext) => {
  // Not with Escape: a key press makes the browser draw focus rings in the pictures that follow.
  await page.mouse.move(1, 1);
  await page
    .locator('.stp-ui-tooltip')
    .first()
    .waitFor({ state: 'hidden', timeout: 2_000 })
    .catch(() => {});
};

/** Keeps a request to the CLI waiting, to see the page meanwhile. Call what it returns to let it through. */
export const holdRequest = async (page: Page, path: string) => {
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  await page.route(
    `**/api/${path}`,
    async (route) => {
      await released;
      await route.continue();
    },
    { times: 1 }
  );
  return () => release();
};

/** Makes a request to the CLI fail the way a broken connection does. */
export const breakRequest = async (page: Page, path: string) => {
  const url = `**/api/${path}`;
  await page.route(url, (route) => route.abort());
  return () => page.unroute(url);
};

export const allowClipboard = (page: Page) => page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
