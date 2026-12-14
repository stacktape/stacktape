/*
 * FOR THE OWNER'S REVIEW ONLY: the four versions of the account modal (`?modal=a` to `d`), removed with the versions
 * he does not pick.
 */

import type { Page } from '@playwright/test';
import type { WizardScenario } from '../fixtures';
import { accountModal, chooseWay, deployButton, openTip, readyToDeploy, toDeploy } from './deploy-walk';
import { journey, type FlowContext } from './shoot';

const { flow } = journey('w8-modal');

/** A Next.js app, Claude Code on the machine, no Stacktape account. */
const SIGNED_OUT: WizardScenario = { project: 'saas-starter', account: 'signed-out', agents: ['claude-code'] };

const box = (page: Page) => accountModal(page);
const button = (page: Page, name: string) => box(page).getByRole('button', { name, exact: true });

const open = async ({ page, start }: FlowContext, version: string) => {
  const wizard = await start({ open: false });
  const url = new URL(wizard.url);
  url.searchParams.set('modal', version);
  await page.goto(url.toString());
  await page.locator('.w-main > *').first().waitFor();
};

for (const version of ['a', 'b', 'c', 'd']) {
  const name = version.toUpperCase();
  flow(`version ${name}`, SIGNED_OUT, async (context) => {
    const { page, shoot } = context;
    await open(context, version);
    await shoot({
      title: `${name} as it opens`,
      note: `Version ${name}. They pressed Deploy to dev without a Stacktape account.`,
      overlay: true,
      reach: async () => {
        await toDeploy(page);
        await readyToDeploy(page);
        await deployButton(page).click();
        await box(page).waitFor();
        await page.mouse.move(1, 1);
      }
    });
    if (version === 'a') {
      await shoot({
        title: `${name} help of the way without an account`,
        note: `Version ${name}. They pointed at the help mark beside "Deploy without an account".`,
        overlay: true,
        hover: true,
        reach: () => openTip(context, box(page).getByRole('button', { name: 'About deploying without an account' }))
      });
      await page.mouse.move(1, 1);
    }
    if (version === 'c') {
      await shoot({
        title: `${name} without an account chosen`,
        note: `Version ${name}. They chose to deploy without an account.`,
        overlay: true,
        reach: () => chooseWay(page, 'Without a Stacktape account')
      });
      await chooseWay(page, 'With a Stacktape account');
    }
    await shoot({
      title: `${name} with an error`,
      note: `Version ${name}. They pressed the main button with nothing typed.`,
      overlay: true,
      reach: async () => {
        await button(page, 'Create account and deploy to dev').click();
        await box(page).getByText('Enter your email address.').waitFor();
      }
    });
    await shoot({
      title: `${name} with the form filled`,
      note: `Version ${name}. They typed an email and a password.`,
      overlay: true,
      reach: async () => {
        await box(page).getByLabel('Email', { exact: true }).fill('ada@example.com');
        await box(page).getByLabel('Password').fill('a long enough password');
        await page.locator(':focus').blur();
      }
    });
    await shoot({
      title: `${name} with an account already`,
      note: `Version ${name}. They pressed "I already have an account".`,
      overlay: true,
      reach: () => box(page).getByRole('button', { name: 'I already have an account' }).click()
    });
    await shoot({
      title: `${name} code step`,
      note: `Version ${name}. They signed up, and Stacktape emailed them a code.`,
      overlay: true,
      reach: async () => {
        await box(page).getByRole('button', { name: 'Create an account' }).click();
        await box(page).getByLabel('Password').fill('a long enough password');
        await button(page, 'Create account and deploy to dev').click();
        await button(page, 'Confirm and deploy to dev').waitFor();
      }
    });
  });
}
