import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './fixtures';

// The Review step for a small Docker Compose project (a web app, a worker, PostgreSQL and Redis), as the v4 release
// post shows it. The scan replays `apps/cli/scripts/init-wizard-fixture/projects/compose-app.json`, the real probe
// output for that project; prices are the CLI's bundled estimate. Run with `pnpm --filter @stacktape/init-ui capture`.
// Two images, because the whole review is taller than one screen: `init-review.png` is the top of the step (the
// summary and the first resources), `init-review-decisions.png` frames an open "Decided for you" row.
const outputDir = fileURLToPath(new URL('../../website/media/out/init-review/', import.meta.url));

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test('the Review step of a compose project', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'compose-app', projectName: 'my-app' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await expect(page.getByRole('button', { name: /^Save .* & continue$/ })).toBeVisible({ timeout: 15_000 });

  // Each resource with the reason and its monthly price; `web` also shows the lines it came from.
  await page.getByRole('tab', { name: /What & why/ }).click();
  const web = page.locator('.wizard-resource').filter({ has: page.getByRole('heading', { name: 'web', exact: true }) });
  await web.getByRole('button', { name: /^Where we saw this/ }).click();
  const database = page
    .locator('.wizard-resource')
    .filter({ has: page.getByRole('heading', { name: 'mainDatabase', exact: true }) });
  await database.getByRole('button', { name: /^Where we saw this/ }).click();

  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${outputDir}init-review.png` });

  // One "Decided for you" row open, with its options.
  await page.getByRole('button', { name: 'Change' }).first().click();
  const options = page.locator('.wizard-decision-options');
  await expect(options).toBeVisible();

  // The whole review is taller than one screen: frame it from the database's jump box to the open decision.
  const first = page
    .locator('.wizard-resource')
    .filter({ has: page.getByRole('heading', { name: 'databaseBastion' }) });
  const top = await first.evaluate((element) => element.getBoundingClientRect().top + window.scrollY - 8);
  const bottom = await options.evaluate((element) => element.getBoundingClientRect().bottom + window.scrollY + 24);
  expect(bottom - top, 'the framed part must fit in the viewport').toBeLessThanOrEqual(900);
  await page.evaluate((y) => window.scrollTo(0, y), top);
  // No hover highlight on whatever row ends up under the pointer.
  await page.mouse.move(0, 0);

  await page.screenshot({ path: `${outputDir}init-review-decisions.png` });
});
