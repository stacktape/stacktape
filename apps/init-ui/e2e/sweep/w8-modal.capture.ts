/*
 * FOR THE OWNER'S REVIEW ONLY: the account modal's three layouts (`?modal=a` to `c`) with its six ways of showing what
 * an account gives (`?features=1` to `6`), removed with the ones he does not pick.
 *
 * Unlike the other journeys, the pictures are named for the pair, not numbered: `<layout>-<features>-<width>.png`
 * (`b-4-2560.png`) in `$SWEEP_OUT/modal/`, with `fit.json` saying for each pair and window whether the dialog's body
 * had to scroll as it opened.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { WizardScenario } from '../fixtures';
import { accountModal, deployButton, readyToDeploy, toDeploy } from './deploy-walk';
import { outRoot } from './output';
import { journey, settle, type FlowContext } from './shoot';

const { flow } = journey('w8-modal');

/** A Next.js app, Claude Code on the machine, no Stacktape account. */
const SIGNED_OUT: WizardScenario = { project: 'saas-starter', account: 'signed-out', agents: ['claude-code'] };

const LAYOUTS = ['a', 'b', 'c'] as const;
const FEATURES = [1, 2, 3, 4, 5, 6] as const;
/** The owner's window (2560 × 1305 CSS pixels), a common laptop, and a small one only measured. */
const DESKTOPS = [
  { width: 2560, height: 1305, shoot: true },
  { width: 1440, height: 900, shoot: true },
  { width: 1280, height: 800, shoot: false }
] as const;

const folder = join(outRoot, 'modal');
const box = (page: Page) => accountModal(page);
const button = (page: Page, name: string) => box(page).getByRole('button', { name, exact: true });
const switchButton = (page: Page, row: string, name: string) =>
  page.getByRole('group', { name: row }).getByRole('button', { name, exact: true });

const picture = async (page: Page, name: string) => {
  await page.mouse.move(1, 1);
  await settle(page);
  mkdirSync(folder, { recursive: true });
  await page.screenshot({ path: join(folder, `${name}.png`), animations: 'allow', caret: 'hide' });
};

/** Whether the dialog's body scrolls, and by how much. */
const overflowOf = (page: Page) =>
  box(page)
    .locator('.w-account-modal-body')
    .evaluate((body) => body.scrollHeight - body.clientHeight);

const openModal = async ({ page, start }: FlowContext, layout: string, features: number) => {
  const wizard = await start({ open: false });
  const url = new URL(wizard.url);
  url.searchParams.set('modal', layout);
  url.searchParams.set('features', String(features));
  await page.goto(url.toString());
  await page.locator('.w-main > *').first().waitFor();
  await toDeploy(page);
  await readyToDeploy(page);
  await deployButton(page).click();
  await box(page).waitFor();
};

const pick = async (page: Page, layout: string, features: number) => {
  await switchButton(page, 'Layout', layout.toUpperCase()).click();
  await switchButton(page, 'Features', String(features)).click();
  await box(page).getByLabel('Email', { exact: true }).waitFor();
};

flow('every pair as it opens', SIGNED_OUT, async (context) => {
  const { page, isPhone, size } = context;
  if (size === 'narrow') return;
  await openModal(context, 'a', 1);
  const fit: Record<string, number> = {};
  const windows = isPhone ? [{ width: 390, height: 844, shoot: true }] : DESKTOPS;
  /* oxlint-disable no-await-in-loop -- one pair after another, in the same open modal */
  for (const view of windows) {
    if (!isPhone) await page.setViewportSize({ width: view.width, height: view.height });
    for (const layout of LAYOUTS) {
      for (const features of FEATURES) {
        await pick(page, layout, features);
        await settle(page);
        fit[`${layout}-${features}-${view.width}`] = await overflowOf(page);
        if (view.shoot) await picture(page, `${layout}-${features}-${view.width}`);
      }
    }
  }
  /* oxlint-enable no-await-in-loop */
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `fit-${size}.json`), JSON.stringify(fit, null, 2));
  if (!isPhone) await contactSheets(page, 2560);
});

/** One image per layout: its six pairs at the given width, two rows of three, each named. */
const contactSheets = async (page: Page, width: number) => {
  await page.setViewportSize({ width: 3840, height: 1400 });
  /* oxlint-disable no-await-in-loop -- one sheet after another */
  for (const layout of LAYOUTS) {
    const cells = FEATURES.map((features) => {
      const name = `${layout}-${features}-${width}`;
      const data = readFileSync(join(folder, `${name}.png`)).toString('base64');
      return `<figure><figcaption>${layout.toUpperCase()} + ${features}</figcaption><img src="data:image/png;base64,${data}"></figure>`;
    }).join('');
    await page.setContent(
      `<style>body{margin:0;padding:16px;background:#0b0e0e;color:#ddd;font:600 16px system-ui;display:grid;grid-template-columns:repeat(3,1fr);gap:16px}figure{margin:0}figcaption{margin:0 0 6px}img{width:100%;display:block;border:1px solid #333}</style>${cells}`
    );
    await page.screenshot({ path: join(folder, `sheet-${layout}.png`), fullPage: true });
  }
  /* oxlint-enable no-await-in-loop */
};

for (const layout of LAYOUTS) {
  flow(`layout ${layout.toUpperCase()} through the form`, SIGNED_OUT, async (context) => {
    const { page, isPhone, size } = context;
    if (size === 'narrow') return;
    if (!isPhone) await page.setViewportSize({ width: 2560, height: 1305 });
    const width = isPhone ? 390 : 2560;
    await openModal(context, layout, 2);
    await button(page, 'Create account and deploy to dev').click();
    await box(page).getByText('Enter your email address.').waitFor();
    await picture(page, `${layout}-2-error-${width}`);
    await box(page).getByRole('button', { name: 'I already have an account' }).click();
    await picture(page, `${layout}-2-sign-in-${width}`);
    await box(page).getByRole('button', { name: 'Create an account' }).click();
    await box(page).getByLabel('Email', { exact: true }).fill('ada@example.com');
    await box(page).getByLabel('Password').fill('a long enough password');
    await button(page, 'Create account and deploy to dev').click();
    await button(page, 'Confirm and deploy to dev').waitFor();
    await picture(page, `${layout}-2-code-${width}`);
  });
}

flow('the Console window, tab by tab', SIGNED_OUT, async (context) => {
  const { page, size } = context;
  if (size !== 'desktop') return;
  await page.setViewportSize({ width: 2560, height: 1305 });
  await openModal(context, 'b', 3);
  const tabs = box(page).getByRole('tab');
  const count = await tabs.count();
  /* oxlint-disable no-await-in-loop -- one tab after another */
  for (let index = 0; index < count; index += 1) {
    await tabs.nth(index).click();
    await picture(page, `b-3-tab-${index + 1}-2560`);
  }
  /* oxlint-enable no-await-in-loop */
});
