import { expect } from '@playwright/test';
import { test } from './fixtures';

/** Start (which agent, and why) and the scan's panel (who reads what, for how long, at what cost). */

const analyzeButton = 'Analyze my project';

test('Start offers the agent used most, says why, and says what is lost without one', async ({ page, startWizard }) => {
  // The page is measured, so it must not be fading in.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const wizard = await startWizard({
    project: 'saas-starter',
    agents: ['claude-code', 'codex'],
    mostUsedAgent: 'codex'
  });
  await page.goto(wizard.url);
  const analyzer = page.locator('.w-analyzer-select');
  await expect(analyzer).toContainText('Codex');
  await expect(analyzer).toContainText('Recommended');
  await expect(page.getByText('We found Codex on this computer, and you use it most.')).toBeVisible();
  const places = async () => [
    await page.getByRole('button', { name: analyzeButton }).boundingBox(),
    await page.locator('.w-start-track').boundingBox()
  ];
  const before = await places();

  await analyzer.click();
  await expect(page.getByRole('option').first()).toContainText(/Codex.*Recommended.*You use it most/s);
  await expect(page.getByRole('option', { name: /^Claude Code/ })).not.toContainText('Recommended');
  await page.getByRole('option', { name: /without AI/ }).click();
  await expect(analyzer).not.toContainText('Recommended');
  await expect(page.locator('.w-start-analyzer')).toContainText('Your code stays on this computer.');
  await expect(page.locator('.w-start-analyzer')).toContainText("AI won't suggest fixes if a deploy fails");
  expect(await places()).toEqual(before);
});

test('with one agent, Start says it was found and does not claim that it is the one used most', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', agents: ['claude-code'], mostUsedAgent: 'claude-code' });
  await page.goto(wizard.url);
  await expect(page.locator('.w-start-analyzer')).toContainText('We found Claude Code on this computer.');
  await expect(page.getByText(/use it most/)).toHaveCount(0);
});

test('the panel counts the tokens of Claude Code while it reads, and Review keeps the total', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: analyzeButton }).click();
  const panel = page.getByRole('region', { name: 'Analysis' });
  await expect(panel).toContainText('Opus 5.5');
  await expect(panel).toContainText('7.3k tokens');
  await expect(panel).toContainText('.env.example');
  await expect(panel).toContainText('variable names only');
  // One clock.
  await expect(page.getByText(/^\d:\d\d$/)).toHaveCount(1);
  wizard.release('scan');
  await expect(page.locator('.ws-receipt')).toHaveText(/^Analyzed by Claude Code · \d+(\.\d)?k tokens$/, {
    timeout: 15_000
  });
});

test('no token count is shown while an agent does not say what it used', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', agents: ['codex'], scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: analyzeButton }).click();
  const panel = page.getByRole('region', { name: 'Analysis' });
  await expect(panel).toContainText('Codex is reading your code');
  await expect(panel).not.toContainText('tokens');
  wizard.release('scan');
  await expect(page.locator('.ws-receipt')).toHaveText('Analyzed by Codex · 41.3k tokens', { timeout: 15_000 });
});

test('a tall list of resources and a small window leave the panel whole, and it never moves', async ({
  page,
  startWizard
}) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  const wizard = await startWizard({ project: 'full-stack-fastapi', scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: analyzeButton }).click();
  const panel = page.getByRole('region', { name: 'Analysis' });
  await expect(panel).toBeVisible();
  const before = await panel.boundingBox();
  await expect(page.getByText('4 found')).toBeVisible();
  expect(await panel.boundingBox()).toEqual(before);
  const bill = (await page.locator('.rv-bill').boundingBox())!;
  expect(before!.y).toBeGreaterThan(bill.y);
  expect(before!.y + before!.height).toBeLessThanOrEqual(bill.y + bill.height);
});

test.describe('with time to read', () => {
  test.use({ hasReadingTime: true });

  test('a scan that is done at once is told long enough to be read, without an agent it did not need', async ({
    page,
    startWizard
  }) => {
    const wizard = await startWizard({ project: 'saas-starter', agentSkipped: true });
    await page.goto(wizard.url);
    await page.getByRole('button', { name: analyzeButton }).click();
    const panel = page.getByRole('region', { name: 'Analysis' });
    await expect(panel).toBeVisible();
    const shownAt = Date.now();
    // What the scan did, with the files it opened, and the way on from the start.
    await expect(panel).toContainText('Stacktape scanned 8 files');
    await expect(page.getByRole('button', { name: /^Go to Review/ })).toBeVisible();
    await expect(page.locator('.ws-tree-row[data-reading]')).toHaveCount(1);
    await expect(panel).toContainText('Found everything without AI');
    await expect(panel).toContainText("Claude Code wasn't needed");
    await expect(panel).not.toContainText(/tokens|Opus/);
    await expect(page.locator('.ws-receipt')).toHaveText("Analyzed without AI. Claude Code wasn't needed.", {
      timeout: 10_000
    });
    expect(Date.now() - shownAt).toBeGreaterThan(4_500);

    // Told once: a reload is on Review at once.
    await page.reload();
    await expect(page.locator('.ws-receipt')).toBeVisible();
    await expect(panel).toHaveCount(0);
  });

  test('Esc skips it', async ({ page, startWizard }) => {
    const wizard = await startWizard({ project: 'saas-starter', agents: [] });
    await page.goto(wizard.url);
    await page.getByRole('button', { name: analyzeButton }).click();
    await expect(page.getByRole('button', { name: /^Go to Review/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.ws-receipt')).toHaveText('Analyzed without AI', { timeout: 1_500 });
  });

  test('nobody who prefers reduced motion waits for it', async ({ page, startWizard }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const wizard = await startWizard({ project: 'saas-starter', agents: [] });
    await page.goto(wizard.url);
    await page.getByRole('button', { name: analyzeButton }).click();
    await expect(page.locator('.ws-receipt')).toBeVisible({ timeout: 2_500 });
  });
});
