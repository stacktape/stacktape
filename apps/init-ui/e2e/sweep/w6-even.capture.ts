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

/** Signed in to an organization the AWS account is not connected to. */
const UNCONNECTED: WizardScenario = { ...SIGNED_OUT, account: 'signed-in-unconnected' };

const box = (page: Page) => accountModal(page);
const button = (page: Page, name: string) => box(page).getByRole('button', { name, exact: true });
const summary = (page: Page) => page.getByRole('region', { name: 'Deploy summary' }).filter({ visible: true });
const live = (page: Page) => page.getByRole('heading', { name: 'Your app is live' }).waitFor({ timeout: 30_000 });
const consoleRow = (page: Page) => page.getByRole('region', { name: 'Stacktape Console' });
const progress = (page: Page) => page.getByRole('complementary', { name: 'Deploy progress' });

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

flow('signed in, connecting on deploy', { ...UNCONNECTED, connect: 'held' }, async ({ page, start, shoot }) => {
  const wizard = await start();
  await shoot({
    title: 'Deploy page with the connection on',
    note: 'They are signed in to Stacktape, and their AWS account is not connected to their organization yet.',
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
      await summary(page).locator('.w-summary-connect').scrollIntoViewIfNeeded();
    }
  });
  await shoot({
    title: 'Deploy page with the connection off',
    note: "They pressed Don't connect.",
    reach: async () => {
      await summary(page).getByRole('button', { name: "Don't connect" }).click();
      await summary(page).getByRole('button', { name: 'Connect', exact: true }).waitFor();
    }
  });
  await shoot({
    title: 'Deploying with the connect step',
    note: 'They switched it back on and pressed Deploy to dev. The deploy connects their AWS account first.',
    reach: async () => {
      await summary(page).getByRole('button', { name: 'Connect', exact: true }).click();
      await deployButton(page).click();
      await progress(page).getByText('Adding one IAM role').waitFor({ timeout: 15_000 });
    }
  });
  await shoot({
    title: 'Live after connecting',
    note: 'The connection and the deploy finished. The deploy went through the Console.',
    reach: async () => {
      wizard.release('connect');
      await live(page);
    }
  });
});

flow(
  'signed in, connecting fails',
  { ...UNCONNECTED, connect: 'fail', deploy: 'held' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await shoot({
      title: 'Deploying after the connection failed',
      note: 'They pressed Deploy to dev signed in, and AWS refused to create the connection.',
      reach: async () => {
        await toDeploy(page);
        await readyToDeploy(page);
        await deployButton(page).click();
        await progress(page).getByRole('status').waitFor({ timeout: 15_000 });
      }
    });
    await shoot({
      title: 'Live after the connection failed',
      note: 'The deploy finished without the connection.',
      reach: async () => {
        wizard.release('deploy');
        await live(page);
        await consoleRow(page).scrollIntoViewIfNeeded();
      }
    });
  }
);

flow('deploying without an account', SIGNED_OUT, async ({ page, start, shoot }) => {
  await start();
  await shoot({
    title: 'Live without an account',
    note: 'They chose to deploy without a Stacktape account.',
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
      await deployButton(page).click();
      await chooseWay(page, 'Without a Stacktape account');
      await button(page, 'Deploy to dev without an account').click();
      await live(page);
      await consoleRow(page).scrollIntoViewIfNeeded();
    }
  });
});

flow(
  'signed in and already connected',
  { ...SIGNED_OUT, account: 'signed-in-connected' },
  async ({ page, start, shoot }) => {
    await start();
    await shoot({
      title: 'Live already connected',
      note: 'They are signed in and their AWS account was connected before. The Deploy button deployed at once.',
      reach: async () => {
        await toDeploy(page);
        await readyToDeploy(page);
        await deployButton(page).click();
        await live(page);
      }
    });
  }
);

flow('the start screen', SIGNED_OUT, async ({ start, shoot }) => {
  await start();
  await shoot({ title: 'Start screen', note: 'They ran stacktape init and the page opened.' });
});
