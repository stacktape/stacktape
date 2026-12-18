/*
 * The account modal, state by state, at the owner's window (2560 × 1305), two laptops (1440 × 900, 1280 × 800), a
 * narrow window (1100 × 800) and a phone (390 × 844). Unlike the other journeys, the pictures are named for the state and the width
 * (`open-2560.png`) in `$SWEEP_OUT/modal/`, with `fit-<size>.json` saying for each how far the dialog's body had to
 * scroll: 0 means everything fits.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { WizardScenario } from '../fixtures';
import { accountModal, deployButton, readyToDeploy, targetChecked, toDeploy } from './deploy-walk';
import { outRoot } from './output';
import { journey, settle } from './shoot';

const { flow } = journey('w8-modal');

/** A Next.js app, Claude Code on the machine, no Stacktape account. */
const SIGNED_OUT: WizardScenario = { project: 'saas-starter', account: 'signed-out', agents: ['claude-code'] };

const DESKTOPS = [
  { width: 2560, height: 1305 },
  { width: 1440, height: 900 },
  { width: 1280, height: 800 }
] as const;

const folder = join(outRoot, 'modal');
const box = (page: Page) => accountModal(page);
const button = (page: Page, name: string) => box(page).getByRole('button', { name, exact: true });

/** How far the dialog's body scrolls. */
const overflowOf = (page: Page) =>
  box(page)
    .locator('.w-account-modal-body')
    .evaluate((body) => body.scrollHeight - body.clientHeight);

const dropMovesToTheCorner = () => {
  for (const type of ['mouseout', 'mouseleave']) {
    window.addEventListener(
      type,
      (event) => {
        if ((event as MouseEvent).clientX === 0 && (event as MouseEvent).clientY === 0)
          event.stopImmediatePropagation();
      },
      true
    );
  }
};

flow('the modal, state by state', SIGNED_OUT, async ({ page: first, isPhone, size, start }) => {
  const windows = { desktop: DESKTOPS, narrow: [{ width: 1100, height: 800 }], phone: [{ width: 390, height: 844 }] }[
    size
  ];
  const fit: Record<string, number> = {};
  await start();
  await toDeploy(first);
  // A phone has no mouse, but headless Chromium's goes back to where it was after every tap, which hides what the tap
  // opened. So a page no mouse ever moved over goes on from here, without its moves back to the corner.
  const page = isPhone ? await first.context().newPage() : first;
  if (isPhone) await page.addInitScript(dropMovesToTheCorner);
  if (isPhone) {
    await page.goto(first.url());
    await targetChecked(page);
    await page
      .getByRole('textbox', { name: /^Value for / })
      .first()
      .waitFor();
  }
  mkdirSync(folder, { recursive: true });
  /** The state at every window; `before` runs again after each resize (a tooltip follows its mark). */
  const pictures = async (state: string, before?: () => Promise<void>) => {
    /* oxlint-disable no-await-in-loop -- one window after another, in the same open modal */
    for (const view of windows) {
      if (!isPhone) await page.setViewportSize(view);
      if (before !== undefined) await before();
      else if (!isPhone) await page.mouse.move(1, 1);
      await settle(page);
      fit[`${state}-${view.width}`] = await overflowOf(page);
      if (state === 'detail') await page.locator('.stp-ui-tooltip').waitFor();
      await page.screenshot({ path: join(folder, `${state}-${view.width}.png`), animations: 'allow', caret: 'hide' });
    }
    /* oxlint-enable no-await-in-loop */
  };

  const press = (target: Locator) => (isPhone ? target.tap() : target.click());
  await readyToDeploy(page);
  await press(deployButton(page));
  await box(page).getByLabel('Email', { exact: true }).waitFor();
  await pictures('open');

  if (size !== 'desktop') {
    await press(box(page).getByRole('button', { name: /^Show / }));
    await pictures('table-opened');
    await press(box(page).getByRole('button', { name: 'Show fewer features' }));
  }
  const help = box(page)
    .getByRole('button', { name: /^About / })
    .first();
  const email = box(page).getByLabel('Email', { exact: true });
  await pictures('detail', async () => {
    // Away and back, so the tooltip opens again beside its mark after the window changed.
    await email.focus();
    await page.locator('.stp-ui-tooltip').waitFor({ state: 'hidden' });
    if (isPhone) await help.tap();
    else {
      // From the keyboard: focus put there by a script opens no tooltip.
      await help.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
    }
    await page.locator('.stp-ui-tooltip').waitFor();
  });
  await email.focus();

  await press(button(page, 'Create account and deploy to dev'));
  await box(page).getByText('Enter your email address.').waitFor();
  await pictures('error');

  await press(button(page, 'I already have an account'));
  await pictures('sign-in');

  await press(button(page, 'Create an account'));
  await box(page).getByLabel('Email', { exact: true }).fill('ada@example.com');
  await box(page).getByLabel('Password').fill('a long enough password');
  await press(button(page, 'Create account and deploy to dev'));
  await button(page, 'Confirm and deploy to dev').waitFor();
  await pictures('code');

  writeFileSync(join(folder, `fit-${size}.json`), JSON.stringify(fit, null, 2));
});
