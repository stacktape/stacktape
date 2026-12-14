import type { Page } from '@playwright/test';
import type { WizardScenario } from '../fixtures';
import {
  accountModal,
  chooseWay,
  deployButton,
  withoutAccount,
  deployFromStart,
  readyToDeploy,
  toDeploy
} from './deploy-walk';
import { journey } from './shoot';

const { flow } = journey('w5-account');

/** The customer the sweep judges for: a Next.js app, Claude Code on the machine, no Stacktape account. */
const NEW_CUSTOMER: WizardScenario = {
  project: 'saas-starter',
  account: 'signed-out',
  agents: ['claude-code'],
  gitHost: 'github'
};

const NEW_PERSON = { email: 'ada@example.com', password: 'a long enough password' };
const EXISTING_PERSON = { email: 'dev@acme.io', password: 'correct horse battery' };

const box = (page: Page) => accountModal(page);
const button = (page: Page, name: string) => box(page).getByRole('button', { name, exact: true });
/** Opens the choice from the Deploy button and picks the account's way. */
const offer = async (page: Page) => {
  await deployButton(page).click();
  await box(page).waitFor();
  await chooseWay(page, 'With a Stacktape account');
};

const type = async (page: Page, { email, password }: { email: string; password: string }) => {
  await box(page).getByLabel('Email', { exact: true }).fill(email);
  await box(page).getByLabel('Password').fill(password);
};
const signUp = async (page: Page, person = NEW_PERSON) => {
  await type(page, person);
  await button(page, 'Create account and deploy to dev').click();
};
const enterCode = async (page: Page, code: string) => {
  await box(page).getByLabel('6-digit code').fill(code);
  await button(page, 'Confirm and deploy to dev').click();
};
const deploying = (page: Page) => page.locator('.w-run').waitFor({ timeout: 15_000 });

flow('signing up before the deploy', NEW_CUSTOMER, async ({ page, start, shoot }) => {
  await start();
  await shoot({
    title: 'The Deploy page before the offer',
    note: 'They reached the Deploy step and have no Stacktape account. The page asks nothing about one.',
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
    }
  });
  await shoot({
    title: 'The sign-up offer',
    note: 'They pressed Deploy to dev and chose to deploy with a Stacktape account.',
    overlay: true,
    reach: () => offer(page)
  });
  await shoot({
    title: 'Sign-up fields left empty',
    note: 'They pressed Create account and deploy without filling anything in.',
    overlay: true,
    reach: () => button(page, 'Create account and deploy to dev').click()
  });
  await shoot({
    title: 'Password too short',
    note: 'They chose a password of five letters.',
    overlay: true,
    reach: () => signUp(page, { ...NEW_PERSON, password: 'short' })
  });
  await shoot({
    title: 'Password found in a leak',
    note: 'They chose password123. Stacktape refuses passwords that were leaked.',
    overlay: true,
    reach: async () => {
      await signUp(page, { ...NEW_PERSON, password: 'password123' });
      await box(page).getByText('known data breaches').waitFor();
    }
  });
  await shoot({
    title: 'Code sent',
    note: 'They chose another password and pressed Create account and deploy. Stacktape emailed them a code.',
    overlay: true,
    reach: async () => {
      await signUp(page);
      await button(page, 'Confirm and deploy to dev').waitFor();
    }
  });
  await shoot({
    title: 'Wrong code',
    note: 'They mistyped the code.',
    overlay: true,
    reach: async () => {
      await enterCode(page, '191919');
      await box(page).getByText("That code isn't correct").waitFor();
    }
  });
  await shoot({
    title: 'Code tried too often',
    note: 'They mistyped it three more times.',
    overlay: true,
    reach: async () => {
      for (const code of ['292929', '393939', '494949']) {
        // oxlint-disable-next-line no-await-in-loop -- one attempt after another
        await enterCode(page, code);
        // oxlint-disable-next-line no-await-in-loop
        await page.locator('.w-account-modal [aria-busy="true"]').waitFor({ state: 'hidden' });
      }
      await box(page).getByText('Too many attempts').waitFor();
    }
  });
  await shoot({
    title: 'New code sent',
    note: 'They asked for a new code.',
    overlay: true,
    reach: async () => {
      await button(page, 'Send a new code').click();
      await box(page).getByText('New code sent.').waitFor();
    }
  });
  await shoot({
    title: 'Deploying after signing up',
    note: 'They entered the code. The deploy started from the offer; the AWS account is not connected to their new organization yet.',
    reach: async () => {
      await enterCode(page, '424242');
      await deploying(page);
    }
  });
  await shoot({
    title: 'Console offer after signing up',
    note: 'The deploy ran on their own AWS credentials, and the Console is one click away.',
    reach: () => page.getByRole('region', { name: 'Stacktape Console' }).waitFor({ timeout: 30_000 })
  });
});

flow('signing in before the deploy', NEW_CUSTOMER, async ({ page, start, shoot }) => {
  await start();
  await shoot({
    title: 'Signing in with an account',
    note: 'They pressed Deploy to dev, have a Stacktape account already, and switched to signing in.',
    overlay: true,
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
      await offer(page);
      await button(page, 'I already have an account').click();
    }
  });
  await shoot({
    title: 'Wrong password',
    note: 'They typed the wrong password.',
    overlay: true,
    reach: async () => {
      await type(page, { ...EXISTING_PERSON, password: 'not this one' });
      await button(page, 'Sign in and deploy to dev').click();
      await box(page).getByText('Incorrect email or password').waitFor();
    }
  });
  await shoot({
    title: 'Account with a second factor',
    note: 'Their account asks for a code from an authenticator app, which only the Console can.',
    overlay: true,
    reach: async () => {
      await type(page, { ...EXISTING_PERSON, email: '2fa@acme.io' });
      await button(page, 'Sign in and deploy to dev').click();
      await button(page, 'Continue in the Console').waitFor();
    }
  });
  await shoot({
    title: 'Approving in the Console tab',
    note: 'They pressed Continue in the Console, which opened it in a new tab.',
    overlay: true,
    reach: async () => {
      await button(page, 'Continue in the Console').click();
      await page.locator('.wizard-signin-code').waitFor();
    }
  });
  await shoot({
    title: 'New tab blocked',
    note: 'They cancelled and pressed Google. Their browser blocked the new tab.',
    overlay: true,
    reach: async () => {
      await button(page, 'Cancel').click();
      await page.evaluate(() => {
        window.open = () => null;
      });
      await button(page, 'Continue with Google').click();
      await page.locator('.wizard-signin-code').waitFor();
    }
  });
  await shoot({
    title: 'Deploying after signing in',
    note: 'They cancelled, and signed in with the right email and password. The deploy started.',
    reach: async () => {
      await button(page, 'Cancel').click();
      await type(page, EXISTING_PERSON);
      await button(page, 'Sign in and deploy to dev').click();
      await deploying(page);
    }
  });
});

flow('several organizations', { ...NEW_CUSTOMER, consoleSignIn: 'organizations' }, async ({ page, start, shoot }) => {
  await start();
  await shoot({
    title: 'Choosing an organization before the deploy',
    note: 'They signed in, and their account is in three organizations.',
    overlay: true,
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
      await offer(page);
      await button(page, 'I already have an account').click();
      await type(page, EXISTING_PERSON);
      await button(page, 'Sign in and deploy to dev').click();
      await box(page).getByText('Choose an organization').waitFor();
    }
  });
});

flow('the CLI stops answering', NEW_CUSTOMER, async ({ page, start, shoot }) => {
  const wizard = await start();
  await shoot({
    title: 'No answer to a sign-up',
    note: 'They pressed Create account and deploy, and the CLI did not answer.',
    overlay: true,
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
      await offer(page);
      await page.route('**/api/sign-in/**', (route) => route.abort());
      await signUp(page);
      await box(page).getByText("Couldn't reach the Stacktape CLI").waitFor();
    }
  });
  await shoot({
    title: 'The CLI has stopped',
    note: 'They stopped init in their terminal.',
    overlay: true,
    reach: async () => {
      await wizard.stop();
      await box(page).getByRole('button', { name: 'Create account and deploy to dev', disabled: true }).waitFor();
    }
  });
});

flow('deploying before entering the code', { ...NEW_CUSTOMER, deploy: 'held' }, async ({ page, start, shoot }) => {
  const wizard = await start();
  await shoot({
    title: 'Deploying with the code not entered',
    note: 'They signed up and pressed Deploy to dev and enter the code later before the code arrived in their email.',
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
      await offer(page);
      await signUp(page);
      await button(page, 'Confirm and deploy to dev').waitFor();
      await button(page, 'Deploy to dev and enter the code later').click();
      await page.locator('.w-run .w-account').waitFor({ timeout: 15_000 });
    }
  });
  await shoot({
    title: 'Live with the code not entered',
    note: 'The deploy worked, and they still have not entered the code.',
    reach: async () => {
      wizard.release('deploy');
      await page.locator('.r-live .w-account').waitFor({ timeout: 30_000 });
      await page.locator('.r-live .w-account').scrollIntoViewIfNeeded();
    }
  });
  await shoot({
    title: 'Live with the code entered',
    note: 'They entered it.',
    reach: async () => {
      await page.locator('.r-live .w-account').getByRole('textbox').fill('424242');
      await page.locator('.r-live .w-account').getByRole('button', { name: 'Confirm', exact: true }).click();
      await page.getByRole('button', { name: 'Connect to the Console' }).waitFor();
    }
  });
});
flow('signing up after a failure', { ...NEW_CUSTOMER, deploy: 'fail' }, async ({ page, start, shoot }) => {
  await start();
  await shoot({
    title: 'The sign-up box after a failed deploy',
    note: 'They deployed without an account and the deploy failed.',
    reach: async () => {
      await deployFromStart(page);
      await page.locator('.r-failed').waitFor({ timeout: 30_000 });
    }
  });
  await shoot({
    title: 'Signed up after a failed deploy',
    note: 'They signed up on the failed screen.',
    reach: async () => {
      const card = page.locator('.w-account.is-card');
      await card.getByLabel('Email', { exact: true }).fill(NEW_PERSON.email);
      await card.getByLabel('Password').fill(NEW_PERSON.password);
      await card.getByRole('button', { name: 'Create account', exact: true }).click();
      await card.getByRole('button', { name: 'Confirm', exact: true }).waitFor();
      await card.getByRole('textbox').fill('424242');
      await card.getByRole('button', { name: 'Confirm', exact: true }).click();
      await page.locator('.w-account-done').waitFor({ timeout: 8_000 });
    }
  });
});

flow('deploying without an account', NEW_CUSTOMER, async ({ page, start, shoot }) => {
  await start();
  await shoot({
    title: 'Deployed without an account',
    note: 'They chose to deploy without a Stacktape account.',
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
      await deployButton(page).click();
      await chooseWay(page, 'Without a Stacktape account');
      await withoutAccount(page).click();
      await page.getByRole('region', { name: 'Stacktape Console' }).waitFor({ timeout: 30_000 });
    }
  });
});
