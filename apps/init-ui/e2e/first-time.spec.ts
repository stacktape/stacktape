import { expect, type Page } from '@playwright/test';
import { test } from './fixtures';

/*
 * What a person who sees Stacktape for the first time asks on each screen: why is this here, how does my code get
 * built, what are these secrets, do I need an account, what is it doing now, and is it done.
 */

const TYPED = 'sk_test_typed_on_review';

const toReview = async (page: Page) => {
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page.getByRole('button', { name: /^Go to Review/ }).click();
  await expect(page.locator('.ws[data-phase="review"]')).toBeVisible();
};

const toDeploy = async (page: Page) => {
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.locator('#deploy-aws')).toHaveClass(/\bis-ready\b/, { timeout: 10_000 });
};

const fillSecrets = async (page: Page) => {
  for (const field of await page.getByRole('textbox', { name: /^Value for / }).all()) {
    // oxlint-disable-next-line no-await-in-loop -- one field after another, as a person types.
    if ((await field.inputValue()) === '') await field.fill('some-value');
  }
};

const line = (page: Page, name: string | RegExp) =>
  page
    .getByRole('list', { name: 'Resources' })
    .locator('.rv-item')
    .filter({ has: page.locator('.rv-row-name strong', { hasText: name }) });

const deployButton = (page: Page) => page.getByRole('button', { name: /^(Deploy to|Update) / });
const tabIcon = (page: Page) => page.locator('link[rel="icon"]').getAttribute('href');

test('each resource on Review says where it comes from and how its code is built', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'full-stack-fastapi' });
  await page.goto(wizard.url);
  await toReview(page);

  await expect(line(page, 'Postgres database').locator('.rv-origin')).toHaveText('from compose.yml');
  await expect(line(page, 'FastAPI service').locator('.rv-origin')).toHaveText('built from your code');
  await expect(line(page, 'React site').locator('.rv-origin')).toHaveText('built from frontend/');
  await expect(line(page, 'Database access server').locator('.rv-origin')).toHaveText('added by Stacktape');

  await line(page, 'FastAPI service').locator('.rv-row-toggle').click();
  const service = line(page, 'FastAPI service');
  await expect(service).toContainText('This is a server that answers web requests.');
  await expect(service.locator('.rv-why-line')).toContainText('backend/app/main.py:17');
  await expect(service).toContainText('uploaded automatically on every deploy. No Dockerfile needed.');
});

test("a service built with the project's own Dockerfile names it, and does not say that none is needed", async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'epic-stack' });
  await page.goto(wizard.url);
  await toReview(page);
  const service = line(page, 'Express service');
  await expect(service.locator('.rv-origin')).toHaveText('built from other/Dockerfile');
  await service.locator('.rv-row-toggle').click();
  await expect(service).toContainText('Built with your other/Dockerfile');
  await expect(service).not.toContainText('No Dockerfile needed');
});

test('a secret typed on Review is the same one on Deploy, and stays in the page until the deploy saves it', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.postData()?.includes(TYPED) === true || request.url().includes(TYPED)) {
      sent.push(new URL(request.url()).pathname);
    }
  });
  await page.goto(wizard.url);
  await toReview(page);

  const secrets = line(page, /^3 secrets$/);
  await expect(secrets).toContainText('1 to enter · 2 generated');
  await secrets.locator('.rv-row-toggle').click();
  // What reads each, and who makes its value: the person, the page, the deploy, or nobody for now.
  const stripe = page.locator('#secret-stripe_secret_key');
  await expect(stripe).toContainText('Read by Next.js site · lib/payments/stripe.ts:10');
  await expect(page.locator('#secret-auth_secret')).toContainText('Generated for you');
  await expect(secrets).toContainText('Password of the Postgres database. Stacktape generates it when you deploy.');
  await expect(secrets).toContainText('Can wait. Only webhooks need this.');

  const field = page.getByRole('textbox', { name: 'Value for STRIPE_SECRET_KEY' });
  // A password field is what makes a browser offer to save what is typed.
  await expect(field).toHaveAttribute('type', 'text');
  await expect(field).toHaveAttribute('autocomplete', 'off');
  const random = await page.getByRole('textbox', { name: 'Value for AUTH_SECRET' }).inputValue();
  await field.fill(TYPED);
  await expect(secrets).toContainText('1 entered · 2 generated');

  // One line is open at a time, and the value is there when the line opens again.
  await line(page, 'Postgres database').locator('.rv-row-toggle').click();
  await expect(secrets.locator('.rv-row-toggle')).toHaveAttribute('aria-expanded', 'false');
  await secrets.locator('.rv-row-toggle').click();
  await expect(field).toHaveValue(TYPED);

  await toDeploy(page);
  await expect(page.locator('#deploy-secrets')).toContainText('1 random and 1 entered');
  await page.getByRole('button', { name: 'Change secrets' }).click();
  await expect(field).toHaveValue(TYPED);
  await expect(page.getByRole('textbox', { name: 'Value for AUTH_SECRET' })).toHaveValue(random);

  // Nowhere but in the page's memory: not in the session, the file, the browser's storage or a request.
  const elsewhere = await page.evaluate(async () => {
    const state = await (await fetch('/api/state')).text();
    return `${state}${JSON.stringify({ ...localStorage })}${JSON.stringify({ ...sessionStorage })}${document.cookie}`;
  });
  expect(elsewhere).toContain('saas-starter');
  expect(elsewhere).not.toContain(TYPED);
  expect(elsewhere).not.toContain(random);
  expect(sent).toEqual([]);

  await deployButton(page).click();
  await expect(page.getByRole('heading', { name: 'Your app is live' })).toBeVisible({ timeout: 15_000 });
  expect(sent).toEqual(['/api/secret']);
});

test('a value taken out of .env between Review and Deploy is not saved from here', async ({ page, startWizard }) => {
  let values = [{ name: 'STRIPE_SECRET_KEY', value: 'sk_test_from_env' }];
  await page.route('**/api/environment-values', (route) => route.fulfill({ json: { file: '.env', values } }));
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await toReview(page);
  await expect(line(page, /^3 secrets$/)).toContainText('1 from .env');

  values = [];
  await toDeploy(page);
  await expect(page.getByRole('textbox', { name: 'Value for STRIPE_SECRET_KEY' })).toHaveValue('');
});

test('empty secrets hold nothing up on Review', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await toReview(page);
  await toDeploy(page);
  await expect(page.locator('.w-bar-next').filter({ visible: true })).toContainText('Next: enter STRIPE_SECRET_KEY');
});

test('deploying without an account is a button of the same size, under the main one', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await toReview(page);
  await toDeploy(page);
  await fillSecrets(page);
  await deployButton(page).click();
  const modal = page.getByRole('dialog');
  const without = modal.getByRole('button', { name: 'Deploy without an account', exact: true });
  await expect(without).toBeVisible();
  const main = await modal.locator('.w-account-modal-slot').getByRole('button').boundingBox();
  const second = await without.boundingBox();
  expect(Math.round(second!.width)).toBe(Math.round(main!.width));
  expect(Math.round(second!.height)).toBe(Math.round(main!.height));
  expect(second!.y).toBeGreaterThan(main!.y);
});

test('every part of the app is listed from the start of the build, in place, until it is done', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'compose-app', deployHolds: ['building', 'uploading'] });
  await page.goto(wizard.url);
  await toReview(page);
  await toDeploy(page);
  await fillSecrets(page);
  await deployButton(page).click();
  const running = page.locator('.r-run');
  const parts = running.locator('.r-group').filter({ has: page.locator('.r-group-part') });
  const places = async () =>
    parts.evaluateAll((rows) =>
      rows.map((row) => {
        const { height } = row.getBoundingClientRect();
        return [row.querySelector('.r-group-name')?.textContent, Math.round(height)];
      })
    );
  await expect(parts).toHaveCount(2);
  const before = await places();
  wizard.release('deploy');
  await expect(running.locator('.r-group-for').first()).toHaveText(/^(Uploading|Uploaded|Waiting)$/);
  expect(await places()).toEqual(before);
});

test('a live app is marked in the page and in the browser tab', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', deployHolds: ['finishing'] });
  await page.goto(wizard.url);
  await toReview(page);
  await toDeploy(page);
  await fillSecrets(page);
  const working = await tabIcon(page);
  await deployButton(page).click();
  await expect(page.locator('.r-run')).toBeVisible();
  await expect(page.locator('.r-done-mark')).toHaveCount(0);
  expect(await tabIcon(page)).toBe(working);
  wizard.release('deploy');
  await expect(page.getByRole('heading', { name: 'Your app is live' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.r-done-mark')).toBeVisible();
  await expect(page).toHaveTitle(/^Live · /);
  expect(await tabIcon(page)).not.toBe(working);
});

test('the picture stands still until something in it is pointed at', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await toReview(page);
  const moving = page.locator('.rv-diagram animateMotion');
  await expect(page.locator('.rv-diagram [data-iso-id]').first()).toBeVisible();
  await expect(moving).toHaveCount(0);
  await line(page, 'Postgres database').locator('.rv-row-toggle').hover();
  await expect(moving).not.toHaveCount(0);
});
