import type { Page } from '@playwright/test';
import type { WizardScenario } from '../fixtures';
import { deployButton, deployFromStart, readyToDeploy, toDeploy } from './deploy-walk';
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

/** The two versions of the offer: the checklist's last row, and under the Deploy button. */
type Version = 'a' | 'b';
const show = (page: Page, version: Version) =>
  page.addInitScript((value) => localStorage.setItem('stacktape-review-account', value), version);

const box = (page: Page) => page.locator('.w-account');
const showBox = (page: Page) => box(page).evaluate((element) => element.scrollIntoView({ block: 'center' }));
const button = (page: Page, name: string) => box(page).getByRole('button', { name, exact: true });

const type = async (page: Page, { email, password }: { email: string; password: string }) => {
  const emailField = box(page).getByLabel('Email');
  const passwordField = box(page).getByLabel(/password/i);
  await page.locator('.w-account-fields, .w-account-field').first().waitFor();
  const isInSteps = await page.locator('.w-account-field').isVisible();
  if (isInSteps && !(await emailField.isVisible())) await button(page, 'Use a different email').click();
  await emailField.fill(email);
  if (isInSteps) await emailField.press('Enter');
  await passwordField.fill(password);
};
const signUp = async (page: Page, person = NEW_PERSON) => {
  await type(page, person);
  await button(page, 'Create account').click();
};
const enterCode = async (page: Page, code: string) => {
  await box(page).getByRole('textbox').fill(code);
  await button(page, 'Confirm').click();
};
const signedIn = (page: Page) => page.locator('.w-account-done').waitFor({ timeout: 8_000 });

for (const version of ['a', 'b'] as const) {
  const where = version === 'a' ? '' : ', under Deploy';

  flow(`signing up before the deploy${where}`, NEW_CUSTOMER, async ({ page, start, shoot }) => {
    await show(page, version);
    await start();
    await shoot({
      title: `The sign-up box before a deploy${where}`,
      note: 'They reached the Deploy step and have no Stacktape account. Nothing asks for one.',
      reach: async () => {
        await toDeploy(page);
        await readyToDeploy(page);
      }
    });
    await shoot({
      title: `The sign-up box${where}`,
      note: 'They scrolled to the sign-up box.',
      viewportOnly: true,
      reach: () => showBox(page)
    });
    await shoot({
      title: `Sign-up fields left empty${where}`,
      note: 'They pressed Create account without filling anything in.',
      viewportOnly: true,
      reach: async () => {
        await button(page, 'Create account').click();
        await showBox(page);
      }
    });
    await shoot({
      title: `Password asked for${where}`,
      note: 'They typed their email. Where there is room for one field, the password is asked for next.',
      viewportOnly: true,
      reach: async () => {
        await type(page, { ...NEW_PERSON, password: '' });
        await showBox(page);
      }
    });
    await shoot({
      title: `Password too short${where}`,
      note: 'They chose a password of five letters.',
      viewportOnly: true,
      reach: async () => {
        await signUp(page, { ...NEW_PERSON, password: 'short' });
        await showBox(page);
      }
    });
    await shoot({
      title: `Password found in a leak${where}`,
      note: 'They chose password123. Stacktape refuses passwords that were leaked.',
      viewportOnly: true,
      reach: async () => {
        await signUp(page, { ...NEW_PERSON, password: 'password123' });
        await box(page).getByText('known data breaches').waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `Code sent${where}`,
      note: 'They chose another password and pressed Create account. Stacktape emailed them a code.',
      viewportOnly: true,
      reach: async () => {
        await signUp(page);
        await button(page, 'Confirm').waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `Wrong code${where}`,
      note: 'They mistyped the code.',
      viewportOnly: true,
      reach: async () => {
        await enterCode(page, '191919');
        await box(page).getByText('That code is not correct').waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `Code tried too often${where}`,
      note: 'They mistyped it three more times.',
      viewportOnly: true,
      reach: async () => {
        for (const code of ['292929', '393939', '494949']) {
          // oxlint-disable-next-line no-await-in-loop -- one attempt after another
          await enterCode(page, code);
          // oxlint-disable-next-line no-await-in-loop
          await page.locator('.w-account [aria-busy="true"]').waitFor({ state: 'hidden' });
        }
        await box(page).getByText('Too many attempts').waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `New code sent${where}`,
      note: 'They asked for a new code.',
      viewportOnly: true,
      reach: async () => {
        await button(page, 'Send a new code').click();
        await box(page).getByText('New code sent.').waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `Signed up${where}`,
      note: 'They entered the code. The AWS account is not connected to their new organization yet, and nothing asks for it.',
      reach: async () => {
        await enterCode(page, '424242');
        await signedIn(page);
        await page.locator('.w-account-done').scrollIntoViewIfNeeded();
      }
    });
    await shoot({
      title: `Console offer after signing up${where}`,
      note: 'They deployed right after signing up. The deploy ran on their own AWS credentials, and the Console is one click away.',
      reach: async () => {
        await deployButton(page).click();
        await page.getByRole('region', { name: 'Stacktape Console' }).waitFor({ timeout: 30_000 });
      }
    });
  });

  flow(`signing in before the deploy${where}`, NEW_CUSTOMER, async ({ page, start, shoot }) => {
    await show(page, version);
    await start();
    await shoot({
      title: `Signing in with an account${where}`,
      note: 'They have a Stacktape account already, and typed the wrong password.',
      viewportOnly: true,
      reach: async () => {
        await toDeploy(page);
        await readyToDeploy(page);
        await button(page, 'I already have an account').click();
        await type(page, { ...EXISTING_PERSON, password: 'not this one' });
        await button(page, 'Sign in').click();
        await box(page).getByText('Incorrect email or password').waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `Account with a second factor${where}`,
      note: 'Their account asks for a code from an authenticator app, which only the Console can.',
      viewportOnly: true,
      reach: async () => {
        await type(page, { ...EXISTING_PERSON, email: '2fa@acme.io' });
        await button(page, 'Sign in').click();
        await button(page, 'Continue in the Console').waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `Approving in the Console tab${where}`,
      note: 'They pressed Continue in the Console, which opened it in a new tab.',
      viewportOnly: true,
      reach: async () => {
        await button(page, 'Continue in the Console').click();
        await page.locator('.wizard-signin-code').waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `New tab blocked${where}`,
      note: 'They cancelled and pressed Google. Their browser blocked the new tab.',
      viewportOnly: true,
      reach: async () => {
        await button(page, 'Cancel').click();
        await page.evaluate(() => {
          window.open = () => null;
        });
        await button(page, 'Continue with Google').click();
        await page.locator('.wizard-signin-code').waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `Signed in with an account${where}`,
      note: 'They cancelled, and signed in with the right email and password.',
      viewportOnly: true,
      reach: async () => {
        await button(page, 'Cancel').click();
        await type(page, EXISTING_PERSON);
        await button(page, 'Sign in').click();
        await signedIn(page);
        await page.locator('.w-account-done').scrollIntoViewIfNeeded();
      }
    });
  });

  flow(
    `several organizations${where}`,
    { ...NEW_CUSTOMER, consoleSignIn: 'organizations' },
    async ({ page, start, shoot }) => {
      await show(page, version);
      await start();
      await shoot({
        title: `Choosing an organization before the deploy${where}`,
        note: 'They signed in, and their account is in three organizations.',
        viewportOnly: true,
        reach: async () => {
          await toDeploy(page);
          await readyToDeploy(page);
          await button(page, 'I already have an account').click();
          await type(page, EXISTING_PERSON);
          await button(page, 'Sign in').click();
          await box(page).getByText('Choose an organization').waitFor();
          await showBox(page);
        }
      });
    }
  );

  flow(`the CLI stops answering${where}`, NEW_CUSTOMER, async ({ page, start, shoot }) => {
    await show(page, version);
    const wizard = await start();
    await shoot({
      title: `No answer to a sign-up${where}`,
      note: 'They pressed Create account, and the CLI did not answer.',
      viewportOnly: true,
      reach: async () => {
        await toDeploy(page);
        await readyToDeploy(page);
        await page.route('**/api/sign-in/**', (route) => route.abort());
        await signUp(page);
        await box(page).getByText("Couldn't reach the Stacktape CLI").waitFor();
        await showBox(page);
      }
    });
    await shoot({
      title: `The CLI has stopped${where}`,
      note: 'They stopped init in their terminal.',
      viewportOnly: true,
      reach: async () => {
        await wizard.stop();
        await page.locator('.w-account').getByRole('button', { name: 'Create account', disabled: true }).waitFor();
        await showBox(page);
      }
    });
  });

  flow(
    `deploying before entering the code${where}`,
    { ...NEW_CUSTOMER, deploy: 'held' },
    async ({ page, start, shoot }) => {
      await show(page, version);
      const wizard = await start();
      await shoot({
        title: `Deploying with the code not entered${where}`,
        note: 'They signed up and pressed Deploy before the code arrived in their email.',
        reach: async () => {
          await toDeploy(page);
          await readyToDeploy(page);
          await signUp(page);
          await button(page, 'Confirm').waitFor();
          await deployButton(page).click();
          await page.locator('.w-run .w-account').waitFor({ timeout: 15_000 });
        }
      });
      await shoot({
        title: `Live with the code not entered${where}`,
        note: 'The deploy worked, and they still have not entered the code.',
        reach: async () => {
          wizard.release('deploy');
          await page.locator('.r-live .w-account').waitFor({ timeout: 30_000 });
          await showBox(page);
        }
      });
      await shoot({
        title: `Live with the code entered${where}`,
        note: 'They entered it.',
        reach: async () => {
          await enterCode(page, '424242');
          await page.getByRole('button', { name: 'Connect to the Console' }).waitFor();
        }
      });
    }
  );
}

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
      await signUp(page);
      await button(page, 'Confirm').waitFor();
      await enterCode(page, '424242');
      await signedIn(page);
    }
  });
});

flow('deploying without an account', NEW_CUSTOMER, async ({ page, start, shoot }) => {
  await start();
  await shoot({
    title: 'Deployed without an account',
    note: 'They pressed Deploy without an account in the sign-up box.',
    reach: async () => {
      await toDeploy(page);
      await readyToDeploy(page);
      await button(page, 'Deploy without an account').click();
      await page.getByRole('region', { name: 'Stacktape Console' }).waitFor({ timeout: 30_000 });
    }
  });
});
