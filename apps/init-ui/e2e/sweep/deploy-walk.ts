/** The way through the wizard that the Deploy and Deploying captures share. */

import type { Locator, Page } from '@playwright/test';
import type { FlowContext } from './shoot';

/** From the first screen to Review, with the analysis's animation skipped. */
export const toReview = async (page: Page) => {
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page
    .getByRole('button', { name: /^Go to Review/ })
    .click({ timeout: 15_000 })
    .catch(() => {});
  await page.getByRole('heading', { name: / on AWS$/ }).waitFor({ timeout: 15_000 });
};

export const continueToDeploy = async (page: Page) => {
  await page.getByRole('button', { name: 'Save and continue' }).click();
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
    .getByRole('button', { name: /^(Deploy to|Update) / })
    .filter({ visible: true })
    .first();

/** The ui-react radio hides its input; its label is what gets clicked. */
export const choose = (page: Page, name: RegExp) => page.locator('label.stp-ui-radio', { hasText: name }).click();

/** The page says nothing is left to do. On a wide screen the bar that carries the mark is hidden. */
export const isReady = (page: Page) => page.locator('.w-bar.is-ready').waitFor({ state: 'attached', timeout: 12_000 });

/** The link to the next thing to do, under the Deploy button. */
export const nextAction = (page: Page) => page.locator('.w-bar-next button').filter({ visible: true }).first();

/** Types a value into every secret that has none. */
export const fillSecrets = async (page: Page) => {
  for (const field of await page.getByRole('textbox', { name: /^Value for / }).all()) {
    // oxlint-disable-next-line no-await-in-loop -- one field after another, as a person types.
    if ((await field.inputValue()) === '') await field.fill('sk_test_51NxExampleExample');
  }
};

/** Does what is left on the Deploy step. */
export const readyToDeploy = async (page: Page) => {
  await fillSecrets(page);
  await isReady(page);
};

/** The choice between deploying with a Stacktape account or without one, which the Deploy button opens signed out. */
export const accountModal = (page: Page) => page.locator('.w-account-modal');

/**
 * Picks one of the two ways to deploy where the modal offers them as cards (version C). The versions that ask for the
 * account have the form open already and no cards: nothing to pick.
 */
export const chooseWay = async (page: Page, way: 'With a Stacktape account' | 'Without a Stacktape account') => {
  const card = accountModal(page).locator('label.stp-ui-radio', { hasText: way });
  if ((await card.count()) > 0) await card.click();
};

/** The modal's button that deploys without an account, in every version. */
export const withoutAccount = (page: Page) =>
  accountModal(page).getByRole('button', { name: /^Deploy (to \S+ )?without an account$/ });

/** Presses Deploy, and deploys without an account when the click asks how. */
export const pressDeploy = async (page: Page) => {
  await deployButton(page).click();
  // The modal opens in the click's own render, so it is there by now or not at all.
  if (await accountModal(page).isVisible()) {
    await chooseWay(page, 'Without a Stacktape account');
    await withoutAccount(page).click();
  }
};

/** From the first screen to a click on Deploy. */
export const deployFromStart = async (page: Page) => {
  await toDeploy(page);
  await readyToDeploy(page);
  await pressDeploy(page);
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
