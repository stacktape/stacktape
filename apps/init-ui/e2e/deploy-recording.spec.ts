import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './fixtures';

/**
 * Recorded real deploys, replayed faster than they ran: the page opens on the running deploy without a click, and every
 * time it shows is the recording's, not the time the replay took.
 */

const recording = (name: 'create' | 'failure') =>
  fileURLToPath(new URL(`../src/__fixtures__/deploy-${name}.jsonl`, import.meta.url));
/** The app of the recordings: a function `api` and a worker service `worker`. */
const factsFile = fileURLToPath(new URL('./recordings/capture-app.json', import.meta.url));

test('a recorded first deploy plays by itself and ends on Live after the time it really took', async ({
  page,
  startWizard
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // About three and a half minutes, recorded; about five seconds here.
  const wizard = await startWizard({
    factsFile,
    projectName: 'pme2e',
    deployRecording: recording('create'),
    speed: 40,
    startAt: 'deploying'
  });
  const openedAt = Date.now();
  await page.goto(wizard.url);

  const progress = page.getByRole('complementary', { name: 'Deploy progress' });
  await expect(progress).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#run');
  // The page's clock runs as fast as the replay: a minute of the deploy passes in seconds.
  await expect(progress.locator('.r-head-clock')).toHaveText(/^[1-9]:\d\d$/, { timeout: 15_000 });
  expect(Date.now() - openedAt).toBeLessThan(15_000);
  // AWS creates both resources of the app, each in its row, until the finished step folds and Live opens.
  const deploy = progress.locator('.r-phase[data-phase="DEPLOY"]');
  await expect(deploy.locator('.r-row-id')).toHaveText(['api', 'worker']);
  const live = page.locator('section[aria-label="Live"]');
  const said = new Set<string>();
  await expect
    .poll(
      async () => {
        const rows = await deploy
          .locator('.r-row')
          .evaluateAll((elements) =>
            elements.map(
              (row) =>
                `${row.querySelector('.r-row-id')?.textContent}: ${row.querySelector('.r-row-text')?.textContent}`
            )
          );
        for (const row of rows) said.add(row);
        return await live.isVisible();
      },
      { timeout: 15_000, intervals: [50] }
    )
    .toBe(true);
  expect([...said]).toEqual(expect.arrayContaining(['api: Ready', 'worker: Ready']));
  // The recording took 3 min 30 s from its first record to its result.
  await expect(live.locator('dt:text-is("Deployed in") + dd')).toHaveText(/^3 min 3[0-2] s$/);
});

test('a recorded failed update ends on the failed screen, and AWS takes its time to put the stack back', async ({
  page,
  startWizard
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const wizard = await startWizard({
    factsFile,
    projectName: 'pme2e',
    deployRecording: recording('failure'),
    target: 'updateable',
    rollback: 'timed',
    // A minute of the session's time, which at this speed is four seconds.
    rollbackSeconds: 60,
    speed: 15,
    startAt: 'deploying'
  });
  await page.goto(wizard.url);
  await expect(page.getByRole('complementary', { name: 'Deploy progress' })).toBeVisible();

  const undo = page.locator('.r-failed-undo');
  await expect(undo).toHaveAttribute('data-rollback', 'running', { timeout: 15_000 });
  await expect(undo).toContainText(/AWS is restoring \S+ to the previous version\. Your app is still running\./);
  await expect(page.getByText('Function not found').first()).toBeVisible();
  await expect(undo).toHaveAttribute('data-rollback', 'done', { timeout: 15_000 });
  await expect(undo).toContainText(/AWS restored \S+ to the previous version\. Your app is still running\./);

  // Deploying again replays the recording again, to the same end.
  await page.getByRole('button', { name: 'Deploy again' }).click();
  await expect(undo).toHaveAttribute('data-rollback', 'running', { timeout: 15_000 });
});
