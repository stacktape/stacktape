import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './fixtures';

/** What is the same on every step: the header's steps, Back and reload, and the page once the CLI has stopped. */

const toReview = async (page: Page) => {
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page.getByRole('button', { name: /^Go to Review/ }).click({ timeout: 15_000 });
  await expect(reviewHeading(page)).toBeVisible({ timeout: 15_000 });
};

const reviewHeading = (page: Page) => page.getByRole('heading', { name: / on AWS$/ });
const deployHeading = (page: Page) => page.getByRole('heading', { level: 1, name: /deploy/i });
const startHeading = (page: Page) => page.getByRole('heading', { name: 'Deploy saas-starter to your AWS account' });
/** A step in the header: a button once it can be opened. */
const stop = (page: Page, name: RegExp) =>
  page.getByRole('navigation', { name: 'Wizard steps' }).getByRole('button', { name });
const boxOf = async (target: Locator) => (await target.boundingBox())!;
const shownStep = (page: Page) => page.locator('[aria-current="step"]');

test('Back, Forward, reload and the header all move between the steps', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await expect(page).toHaveTitle('Start · saas-starter');
  // The one-time token leaves the address at once.
  await expect(page).toHaveURL(/\/#analyze$/);
  await toReview(page);
  await expect(page).toHaveTitle('Review · saas-starter');
  await page.getByRole('button', { name: 'Save and continue' }).click();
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
  // The step on the page is the marked one, though the run has gone past it.
  await expect(shownStep(page).locator('.w-stop')).toHaveClass(/is-current is-shown/);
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
  await expect(page.getByText(/A new analysis replaces your current proposal/)).toBeVisible();
  await page.locator('.w-analyzer-select').click();
  await page.getByRole('option', { name: /without AI/ }).click();
  await page.getByRole('button', { name: 'Analyze again' }).click();
  await page.getByRole('button', { name: /^Go to Review/ }).click({ timeout: 15_000 });
  await expect(reviewHeading(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Analyzed without AI')).toBeVisible();
});

test('a running deploy can be looked back from: Review is read-only and leads back', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'go-clean-template', account: 'signed-out', deploy: 'held' });
  await page.goto(wizard.url);
  await toReview(page);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.locator('#deploy-aws')).toHaveClass(/\bis-ready\b/, { timeout: 10_000 });
  for (const field of await page.getByRole('textbox', { name: /^Value for / }).all()) {
    // oxlint-disable-next-line no-await-in-loop -- one field after another, as a person types.
    if ((await field.inputValue()) === '') await field.fill('some-value');
  }
  await page
    .getByRole('button', { name: /^Deploy to / })
    .first()
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Deploy without an account', exact: true }).click();
  await expect(page).toHaveURL(/#run$/, { timeout: 10_000 });
  await expect(page).toHaveTitle(/^Deploying \d:\d\d · /);

  await page.goBack();
  await expect(reviewHeading(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save and continue' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to deploy' }).click();
  await expect(page).toHaveURL(/#run$/);
});

test('once the CLI stops, the page freezes and says what is true for its step', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await toReview(page);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(deployHeading(page)).toBeVisible();
  await wizard.stop();

  // The CLI says goodbye, so nothing has to time out first.
  const bar = page.locator('.w-stopped');
  await expect(bar).toContainText('stacktape init has stopped. stacktape.yml is saved.', { timeout: 2_000 });
  await expect(bar.getByRole('button', { name: 'Copy deploy command' })).toBeEnabled();
  // Said once: not in the header too.
  await expect(page.getByRole('banner')).not.toContainText('init stopped');
  await expect(page.locator('main')).toHaveAttribute('inert', '');
  await expect(page).toHaveTitle('Stopped · saas-starter');
});

test('a scan that the CLI left says so instead of scanning on', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  const pulse = page.locator('.ws-pulse');
  const beam = page.locator('.ws-tree-beam');
  await expect(pulse).toBeVisible();
  await expect(beam).toBeVisible();
  await wizard.stop();
  await expect(page.locator('.w-stopped')).toContainText('Run it again');
  expect(await pulse.evaluate((element) => getComputedStyle(element, '::after').animationPlayState)).toBe('paused');
  expect(await beam.evaluate((element) => getComputedStyle(element).animationPlayState)).toBe('paused');
});

test('a step that fails to draw leaves the header, so another step can be opened', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await toReview(page);
  await page.getByRole('button', { name: 'Save and continue' }).click();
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
  await expect(page.getByRole('heading', { name: "Couldn't load this step" })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Wizard steps' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload page' })).toBeVisible();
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
  const panel = page.getByRole('region', { name: 'Analysis' });
  const head = page.locator('.ws-head');
  await expect(head).toContainText('This usually takes about 1 min.');
  const withoutAi = page.getByRole('button', { name: 'Analyze without AI instead' });
  await expect(withoutAi).toHaveCount(0);
  await page.clock.fastForward('01:05');
  await expect(head).toContainText('This is taking longer than usual.');
  await withoutAi.click();
  await expect(panel).toContainText(/Stacktape (is scanning your code|scanned)/);
  await expect(panel).not.toContainText('Claude Code');
  await expect(withoutAi).toHaveCount(0);
  wizard.release('scan');
  await page.getByRole('button', { name: /^Go to Review/ }).click({ timeout: 15_000 });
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

test('on a phone, a save that failed and the help bubbles leave the header, the title and Continue in view', async ({
  page,
  startWizard
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await toReview(page);
  const next = page.getByRole('button', { name: 'Save and continue' });

  await page.route('**/api/write', (route) => route.fulfill({ status: 400, json: {} }));
  await next.click();
  const notice = page.locator('.w-notice');
  await expect(notice).toContainText('try again');
  const [title, failure, bar] = await Promise.all(
    [reviewHeading(page), notice, page.locator('.w-bar')].map((target) => boxOf(target))
  );
  expect(title!.y + title!.height).toBeLessThan(failure!.y);
  expect(failure!.y + failure!.height).toBeLessThanOrEqual(bar!.y);
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toHaveCount(0);

  // The total's is among them, over the bar.
  await page.locator('.w-bar-opener > button').click();
  const marks = await page.locator('main .w-info:visible').all();
  expect(marks.length).toBeGreaterThan(1);
  const bubble = page.locator('.stp-ui-tooltip');
  /* oxlint-disable no-await-in-loop -- one help bubble at a time */
  for (const mark of marks) {
    await mark.evaluate((element) => element.scrollIntoView({ block: 'nearest' }));
    await mark.dispatchEvent('mouseenter');
    await expect(bubble).toHaveCount(1);
    const shown = await boxOf(bubble);
    expect(shown.y).toBeGreaterThanOrEqual(60);
    expect(shown.y + shown.height).toBeLessThanOrEqual(bar!.y);
    await mark.dispatchEvent('mouseleave');
    await expect(bubble).toHaveCount(0);
  }
  /* oxlint-enable no-await-in-loop */
});
