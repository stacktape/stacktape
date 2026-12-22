import { expect, type Page } from '@playwright/test';
import { test, type ScriptedWizard, type WizardScenario } from './fixtures';

/*
 * Signing in from the account modal through the small window. The window shows the fixture's "Test sign-in" page in
 * place of Google, GitHub and the Console; its return to the wizard's server and everything after it are the real ones.
 */

const SIGNED_OUT: WizardScenario = { project: 'saas-starter', account: 'signed-out' };

const modal = (page: Page) => page.getByRole('dialog');
const button = (page: Page, name: string) => modal(page).getByRole('button', { name, exact: true });
const email = (page: Page) => modal(page).getByLabel('Email', { exact: true });
const live = (page: Page) => page.getByRole('heading', { name: 'Your app is live' });

/** From the first screen to the open account modal. */
const openModal = async (page: Page, wizard: ScriptedWizard) => {
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page.getByRole('button', { name: /^Go to Review/ }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.locator('#deploy-aws')).toHaveClass(/\bis-ready\b/, { timeout: 10_000 });
  for (const field of await page.getByRole('textbox', { name: /^Value for / }).all()) {
    // One field after another, as a person types.
    await field.fill('some-value');
  }
  await page.getByRole('button', { name: 'Deploy to dev' }).click();
  await expect(email(page)).toBeFocused();
};

/** Presses a button that signs in, and hands back the window it opens. */
const openWindow = async (page: Page, name: string) => {
  const opened = page.waitForEvent('popup');
  await button(page, name).click();
  const popup = await opened;
  await expect(popup.getByRole('heading', { name: 'Test sign-in' })).toBeVisible();
  return popup;
};

const finish = (popup: Page, outcome: string) => popup.getByRole('button', { name: outcome, exact: true }).click();

declare global {
  interface Window {
    /** Every answer and event the page got from the CLI since `recordWhatArrives`. */
    arrived?: string[];
  }
}

/** Notes every answer and event the page gets from the CLI. */
const recordWhatArrives = (page: Page) =>
  page.addInitScript(() => {
    const arrived: string[] = [];
    window.arrived = arrived;
    const { fetch: ask } = window;
    window.fetch = Object.assign(async (...request: Parameters<typeof ask>) => {
      const response = await ask(...request);
      void response
        .clone()
        .text()
        .then((text) => arrived.push(text));
      return response;
    }, ask);
    const listen = EventSource.prototype.addEventListener;
    EventSource.prototype.addEventListener = function (this: EventSource, type: string, ...rest: [never]) {
      listen.call(this, type, (event: Event) => arrived.push(String((event as MessageEvent).data)));
      listen.call(this, type, ...rest);
    };
  });

test('Google signs in through a window that closes itself, and the deploy starts', async ({ page, startWizard }) => {
  await recordWhatArrives(page);
  await openModal(page, await startWizard(SIGNED_OUT));
  const skip = button(page, 'Deploy without an account');
  const before = await skip.boundingBox();

  const popup = await openWindow(page, 'Continue with Google');
  await expect(popup.getByText('The real window shows Google here.')).toBeVisible();
  await expect(modal(page).getByRole('status')).toContainText('Waiting for Google');
  await expect(button(page, 'Waiting for Google')).toBeDisabled();
  // Nothing moved, and the form is in view but out of reach.
  expect(await skip.boundingBox()).toEqual(before);
  await expect(email(page)).toBeVisible();
  await expect(modal(page).locator('[inert]')).toContainText('Password');

  const closed = popup.waitForEvent('close');
  await finish(popup, 'Signed in, one organization');
  await closed;
  await expect(live(page)).toBeVisible({ timeout: 15_000 });
  // What the window brought back stays with the CLI.
  const seen = await page.evaluate(() => (window.arrived ?? []).join('\n'));
  expect(seen).toContain('"window"');
  // Only the event stream brings this.
  expect(seen).toContain('"signedIn":true');
  expect(seen).not.toContain('fixture-code');
  expect(seen).not.toContain('fixture-session-token');
  expect(seen).not.toContain('verifier');
});

test('GitHub with several organizations asks which one, then deploys', async ({ page, startWizard }) => {
  await openModal(page, await startWizard(SIGNED_OUT));
  const popup = await openWindow(page, 'Continue with GitHub');
  await expect(popup.getByText('The real window shows GitHub here.')).toBeVisible();
  await finish(popup, 'Signed in, three organizations');
  await expect(modal(page).getByRole('heading', { name: 'Choose an organization' })).toBeVisible();
  await expect(button(page, 'Acme')).toBeFocused();
  await button(page, 'Northwind Commerce').click();
  await expect(live(page)).toBeVisible({ timeout: 15_000 });
});

test('a window closed early gives the form back with the email in it', async ({ page, startWizard }) => {
  await openModal(page, await startWizard(SIGNED_OUT));
  await email(page).fill('ada@example.com');
  await finish(await openWindow(page, 'Continue with Google'), 'Close the window');
  await expect(email(page)).toHaveValue('ada@example.com');
  await expect(modal(page).getByRole('alert')).toHaveCount(0);
  await expect(button(page, 'Continue with Google')).toBeFocused();
  // It can be tried again at once.
  await finish(await openWindow(page, 'Continue with Google'), 'Signed in, one organization');
  await expect(live(page)).toBeVisible({ timeout: 15_000 });
});

test('a refusal and a lost connection are said in the form, which still works', async ({ page, startWizard }) => {
  await openModal(page, await startWizard(SIGNED_OUT));
  await email(page).fill('ada@example.com');
  await finish(await openWindow(page, 'Continue with Google'), 'Say no to Stacktape');
  await expect(modal(page).getByRole('alert')).toHaveText('Sign-in was cancelled. Try again, or use your email.');
  await expect(email(page)).toHaveValue('ada@example.com');

  await finish(await openWindow(page, 'Continue with GitHub'), 'Lose the connection');
  await expect(modal(page).getByRole('alert')).toContainText("Couldn't reach Stacktape");
  await finish(await openWindow(page, 'Continue with GitHub'), 'Signed in, one organization');
  await expect(live(page)).toBeVisible({ timeout: 15_000 });
});

test('a blocked window is opened with a link instead', async ({ page, startWizard }) => {
  await openModal(page, await startWizard(SIGNED_OUT));
  await page.evaluate(() => {
    window.open = () => null;
  });
  await button(page, 'Continue with Google').click();
  await expect(modal(page).getByRole('status')).toHaveText('Your browser blocked the window.');
  const opened = page.context().waitForEvent('page');
  await modal(page).getByRole('link', { name: 'Open sign-in' }).click();
  await finish(await opened, 'Signed in, one organization');
  await expect(live(page)).toBeVisible({ timeout: 15_000 });
});

test('"Open it again" brings the window back, and Cancel closes it', async ({ page, startWizard }) => {
  await openModal(page, await startWizard(SIGNED_OUT));
  await email(page).fill('ada@example.com');
  const popup = await openWindow(page, 'Continue with Google');
  await button(page, 'Open it again').click();
  await expect(popup.getByRole('heading', { name: 'Test sign-in' })).toBeVisible();
  expect(page.context().pages()).toHaveLength(2);

  const closed = popup.waitForEvent('close');
  await button(page, 'Cancel').click();
  await closed;
  await expect(email(page)).toHaveValue('ada@example.com');
  await expect(modal(page).getByRole('alert')).toHaveCount(0);
});

test('a sign-in still goes through when the provider cuts the window off from the page', async ({
  page,
  startWizard
}) => {
  await openModal(page, await startWizard({ ...SIGNED_OUT, signInWindow: 'cut-off' }));
  const popup = await openWindow(page, 'Continue with Google');
  // To this page the window looks closed, so the form is back while the person is still signing in.
  await expect(email(page)).toBeVisible();
  await finish(popup, 'Signed in, one organization');
  await expect(live(page)).toBeVisible({ timeout: 15_000 });
});

test('with a Console that has no such window, the code is approved there', async ({ page, startWizard }) => {
  await openModal(page, await startWizard({ ...SIGNED_OUT, signInWindow: 'unknown' }));
  const opened = page.waitForEvent('popup');
  await button(page, 'Continue with Google').click();
  const approval = await opened;
  await expect(modal(page).getByRole('status', { name: 'Sign-in code' })).toHaveText('WDJB-MJHT');
  await approval.getByRole('button', { name: 'Approve' }).click();
  await expect(live(page)).toBeVisible({ timeout: 15_000 });
});

test('signing in that moves the deploy to a connected AWS account starts nothing until Deploy is pressed again', async ({
  page,
  startWizard
}) => {
  await openModal(page, await startWizard({ ...SIGNED_OUT, connectedAccounts: ['acme-production'] }));
  await finish(await openWindow(page, 'Continue with Google'), 'Signed in, one organization');
  await expect(page.locator('#deploy-aws')).toContainText('Connected to Acme in Stacktape', {
    timeout: 15_000
  });
  const said = page.getByText('Nothing is deployed yet: signing in changed the AWS account to acme-production.');
  await expect(said.filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });
  await expect(modal(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Deploy to dev' }).click();
  await expect(live(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('main')).toContainText('6042 1883 7745');
});

test('signing in to an organization with several connected AWS accounts asks which one, and deploys nothing', async ({
  page,
  startWizard
}) => {
  await openModal(page, await startWizard({ ...SIGNED_OUT, connectedAccounts: ['acme-production', 'acme-staging'] }));
  await finish(await openWindow(page, 'Continue with Google'), 'Signed in, one organization');
  await expect(page.getByRole('button', { name: 'choose an AWS account' }).first()).toBeVisible({
    timeout: 15_000
  });
  await expect(modal(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Deploy to dev' })).toBeVisible();
});
