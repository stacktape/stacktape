import type { Page } from '@playwright/test';
import type { WizardScenario } from '../fixtures';
import { accountModal, chooseWay, deployButton, readyToDeploy, toDeploy } from './deploy-walk';
import { journey } from './shoot';

const { flow } = journey('w6-even');

/** A Next.js app, Claude Code on the machine, no Stacktape account. */
const SIGNED_OUT: WizardScenario = {
  project: 'saas-starter',
  account: 'signed-out',
  agents: ['claude-code']
};

const box = (page: Page) => accountModal(page);
const button = (page: Page, name: string) => box(page).getByRole('button', { name, exact: true });

flow('the two ways', SIGNED_OUT, async ({ page, start, shoot }) => {
  await start();
  await shoot({
    title: 'Modal with nothing chosen',
    note: 'They pressed Deploy to dev without a Stacktape account. Neither way is chosen and the button waits.',
    overlay: true,
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
      await deployButton(page).click();
      await box(page).waitFor();
    }
  });
  await shoot({
    title: 'Modal with an account chosen',
    note: 'They chose to deploy with a Stacktape account. The sign-up form opened inside the card.',
    overlay: true,
    reach: () => chooseWay(page, 'With a Stacktape account')
  });
  await shoot({
    title: 'Modal with no account chosen',
    note: 'They chose to deploy without an account instead.',
    overlay: true,
    reach: () => chooseWay(page, 'Without a Stacktape account')
  });
  await shoot({
    title: 'Modal code step',
    note: 'They chose the account, signed up, and Stacktape emailed them a code.',
    overlay: true,
    reach: async () => {
      await chooseWay(page, 'With a Stacktape account');
      await box(page).getByLabel('Email', { exact: true }).fill('ada@example.com');
      await box(page).getByLabel('Password').fill('a long enough password');
      await button(page, 'Create account and deploy to dev').click();
      await button(page, 'Confirm and deploy to dev').waitFor();
    }
  });
});
