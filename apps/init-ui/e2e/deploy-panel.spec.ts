import { expect, type Page } from '@playwright/test';
import { test } from './fixtures';
import { deployFromStart } from './sweep/deploy-walk';

/**
 * The Deploying screen's progress panel: the step AWS works on lists every resource of the app before anything starts,
 * in the order of the picture beside it, and each row changes its state in place while the deploy goes on.
 */

/** The rows of the open step: each resource's name in the file and where its row is. */
const rowPlaces = (page: Page) =>
  page.locator('.r-phase.is-open .r-row').evaluateAll((rows) =>
    rows.map((row) => {
      const { y, height } = row.getBoundingClientRect();
      return { name: row.querySelector('.r-row-id')?.textContent, y: Math.round(y), height: Math.round(height) };
    })
  );

const rowTexts = (page: Page) => page.locator('.r-phase.is-open .r-row-text').allInnerTexts();

test('the stack step lists every resource before AWS starts, and its rows keep their places', async ({
  page,
  startWizard
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const wizard = await startWizard({
    project: 'compose-app',
    account: 'signed-out',
    gitHost: 'github',
    deployHolds: ['stack', 'creating']
  });
  await page.goto(wizard.url);
  await deployFromStart(page);

  const progress = page.getByRole('complementary', { name: 'Deploy progress' });
  await expect(progress.locator('.r-phase[data-phase="DEPLOY"]')).toHaveClass(/is-open/, { timeout: 60_000 });
  // Held right after the stack operation planned its resources: nothing has started yet, and every row is there.
  const names = ['web', 'worker', 'mainDatabase', 'cache', 'databaseBastion'];
  await expect(progress.locator('.r-phase.is-open .r-row-id')).toHaveText(names);
  expect(new Set(await rowTexts(page))).toEqual(new Set(['Waiting']));
  await expect(progress.locator('.r-head')).toContainText(/0 of \d+ AWS resources/);
  await expect(progress.locator('.r-head')).toContainText('Step 4 of 5');
  const before = await rowPlaces(page);

  // Half of it made: the same rows in the same places, now saying what AWS works on.
  wizard.release('deploy');
  await expect.poll(async () => (await rowTexts(page)).some((text) => text !== 'Waiting')).toBe(true);
  await expect(progress.locator('.r-head-count')).not.toHaveText(/^0 of/);
  expect(await rowPlaces(page)).toEqual(before);
  // A first deploy creates every resource: none of them is said to stay as it was.
  expect(await rowTexts(page)).not.toContain('No changes');

  // Opening a row shows its AWS resources below it and moves nothing above.
  const database = progress.locator('.r-row', { hasText: 'mainDatabase' });
  await database.getByRole('button').click();
  await expect(database.getByRole('list', { name: /^AWS resources for/ })).toContainText('MainDatabaseDbInstance');
  const opened = await rowPlaces(page);
  const above = before.filter(
    (row) => row.name !== undefined && names.indexOf(row.name!) <= names.indexOf('mainDatabase')
  );
  expect(opened.slice(0, above.length)).toEqual(above);
  wizard.release('deploy');
});
