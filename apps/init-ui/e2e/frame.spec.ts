import { expect, type Page } from '@playwright/test';
import { test } from './fixtures';

/** What is the same on every step: the header's steps, Back and reload, and the page once the CLI has stopped. */

const toReview = async (page: Page) => {
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page.getByRole('button', { name: /^Skip/ }).click({ timeout: 15_000 });
  await expect(reviewHeading(page)).toBeVisible({ timeout: 15_000 });
};

const reviewHeading = (page: Page) => page.getByRole('heading', { name: / on AWS$/ });
const deployHeading = (page: Page) => page.getByRole('heading', { level: 1, name: /deploy/i });
const startHeading = (page: Page) => page.getByRole('heading', { name: 'Deploy saas-starter to your AWS account' });
/** A step in the header: a button once it can be opened. */
const stop = (page: Page, name: RegExp) =>
  page.getByRole('navigation', { name: 'Progress' }).getByRole('button', { name });
const shownStep = (page: Page) => page.locator('[aria-current="step"]');

test('Back, Forward, reload and the header all move between the steps', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await expect(page).toHaveTitle('Start · saas-starter');
  // The one-time token leaves the address at once.
  await expect(page).toHaveURL(/\/#analyze$/);
  await toReview(page);
  await expect(page).toHaveTitle('Review · saas-starter');
  await page.getByRole('button', { name: 'Continue to deploy' }).click();
  await expect(deployHeading(page)).toBeVisible();
  await expect(page).toHaveURL(/#deploy$/);

  await page.goBack();
  await expect(reviewHeading(page)).toBeVisible();
  await page.reload();
  await expect(reviewHeading(page)).toBeVisible();
  await expect(shownStep(page)).toContainText('Review');
  await page.goForward();
  await expect(deployHeading(page)).toBeVisible();

  // The header opens every step that was reached, back and forth.
  await stop(page, /^Review/).click();
  await expect(reviewHeading(page)).toBeVisible();
  await stop(page, /^Deploy/).click();
  await expect(deployHeading(page)).toBeVisible();
  await stop(page, /^Analyze/).click();
  await expect(startHeading(page)).toBeVisible();
  await expect(stop(page, /^Live/)).toHaveCount(0);
});

test('the project is analyzed again another way, and the new proposal takes the place of the old one', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await toReview(page);
  await stop(page, /^Analyze/).click();
  await expect(page.getByText(/Replaces the proposal/)).toBeVisible();
  await page.locator('.w-analyzer-select').click();
  await page.getByRole('option', { name: /without AI/ }).click();
  await page.getByRole('button', { name: 'Analyze again' }).click();
  await page.getByRole('button', { name: /^Skip/ }).click({ timeout: 15_000 });
  await expect(reviewHeading(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Analyzed without AI')).toBeVisible();
});

test('a running deploy can be looked back from: Review is read-only and leads back', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'go-clean-template', account: 'signed-out', deploy: 'held' });
  await page.goto(wizard.url);
  await toReview(page);
  await page.getByRole('button', { name: 'Continue to deploy' }).click();
  await expect(page.locator('#deploy-aws')).toHaveClass(/\bis-ready\b/, { timeout: 10_000 });
  for (const field of await page.getByRole('textbox', { name: /^Value for / }).all()) {
    // oxlint-disable-next-line no-await-in-loop -- one field after another, as a person types.
    if ((await field.inputValue()) === '') await field.fill('some-value');
  }
  await page
    .getByRole('button', { name: /^Deploy to / })
    .first()
    .click();
  await expect(page).toHaveURL(/#run$/, { timeout: 10_000 });
  await expect(page).toHaveTitle(/^Deploying \d:\d\d · /);

  await page.goBack();
  await expect(reviewHeading(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue to deploy' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to the deploy' }).click();
  await expect(page).toHaveURL(/#run$/);
});

test('once the CLI stops, the page freezes and says what is true for its step', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await toReview(page);
  await page.getByRole('button', { name: 'Continue to deploy' }).click();
  await expect(deployHeading(page)).toBeVisible();
  await wizard.stop();

  // The CLI says goodbye, so nothing has to time out first.
  const bar = page.locator('.w-stopped');
  await expect(bar).toContainText('stacktape init has stopped. stacktape.yml is saved.', { timeout: 2_000 });
  await expect(bar.getByRole('button', { name: 'Copy deploy command' })).toBeEnabled();
  // Said once: not in the header too.
  await expect(page.getByRole('banner')).not.toContainText('has stopped');
  await expect(page.locator('main')).toHaveAttribute('inert', '');
  await expect(page).toHaveTitle('Stopped · saas-starter');
});

test('a scan that the CLI left says so instead of scanning on', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await expect(page.locator('.ws-tree-beam')).toBeVisible();
  await wizard.stop();
  await expect(page.locator('.w-stopped')).toContainText('Run it again');
  const beam = page.locator('.ws-tree-beam');
  expect(await beam.evaluate((element) => getComputedStyle(element).animationPlayState)).toBe('paused');
});

test('a step that fails to draw leaves the header, so another step can be opened', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await toReview(page);
  await page.getByRole('button', { name: 'Continue to deploy' }).click();
  await expect(deployHeading(page)).toBeVisible();
  // A state the page cannot draw: the summary lists the resources by their type.
  const session = await page.evaluate(
    async () =>
      (await (await fetch('/api/session')).json()) as { state: { composition: { resources: Record<string, unknown> } } }
  );
  session.state.composition.resources = { app: null };
  await page.route('**/api/session', (route) => route.fulfill({ json: session }));
  await page.route('**/api/events', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('heading', { name: 'This step could not be shown' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Progress' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload the page' })).toBeVisible();
});

test('an analysis can be stopped, and given up on for one without AI once it takes too long', async ({
  page,
  startWizard
}) => {
  await page.clock.install();
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(startHeading(page)).toBeVisible();

  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await expect(page.locator('.ws-elapsed')).toContainText('of about 1 min');
  const withoutAi = page.getByRole('button', { name: 'Analyze without AI instead' });
  await expect(withoutAi).toHaveCount(0);
  await page.clock.fastForward('01:05');
  await expect(page.locator('.ws-elapsed')).toContainText('longer than usual');
  await withoutAi.click();
  await expect(page.locator('.ws-status')).toContainText('Manifests and config files, without AI');
  await expect(withoutAi).toHaveCount(0);
  wizard.release('scan');
  await page.getByRole('button', { name: /^Skip/ }).click({ timeout: 15_000 });
  await expect(reviewHeading(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Analyzed without AI')).toBeVisible();
});

test('a pressed button keeps its width, so nothing beside it moves', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  const analyze = page.getByRole('button', { name: 'Analyze my project' });
  const select = page.locator('.w-analyzer-select');
  await expect(analyze).toBeVisible();
  const places = async () =>
    [await analyze.boundingBox(), await select.boundingBox()].map((box) => ({ x: box?.x, width: box?.width }));
  const idle = await places();
  // The request is never answered: the button stays busy.
  await page.route('**/api/start', () => {});
  await analyze.click();
  await expect(analyze).toHaveAttribute('aria-busy', 'true');
  expect(await places()).toEqual(idle);
});
