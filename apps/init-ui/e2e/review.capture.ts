import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { test } from './fixtures';

// The Review step for a small Docker Compose project (a web app, a worker, PostgreSQL and Redis), as the v4 release
// post shows it. The scan replays `apps/cli/scripts/init-wizard-fixture/projects/compose-app.json`, the real probe
// output for that project; prices are the CLI's bundled estimate. Run with `pnpm --filter @stacktape/init-ui capture`.
// Two images: `init-review.png` is the step as it opens (the diagram, the resources with their prices, the file),
// `init-review-decisions.png` is the database opened, with its settings and what each option costs.
const outputDir = fileURLToPath(new URL('../../website/media/out/init-review/', import.meta.url));

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

test('the Review step of a compose project', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'compose-app', projectName: 'my-app' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  // The reveal plays first when the recorded scan has files to show; Review follows either way.
  const review = page.getByRole('heading', { name: 'my-app on AWS' });
  const skip = page.getByRole('button', { name: /^Skip/ });
  await expect(review.or(skip).first()).toBeVisible({ timeout: 15_000 });
  if (await skip.isVisible()) await skip.click();
  await expect(review).toBeVisible({ timeout: 15_000 });
  // Every resource has its price, and the file is drawn.
  await expect(page.locator('.rv-skeleton')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.monaco-editor .view-line').first()).toBeVisible({ timeout: 15_000 });

  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
  // No hover highlight on whatever ends up under the pointer.
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${outputDir}init-review.png` });

  // The database opened from the picture: its settings beside it, its block marked in the file.
  await page.locator('[data-iso-kind="node"][data-iso-id="mainDatabase"]').click();
  await expect(page.getByRole('complementary', { name: /database settings$/ })).toBeVisible();
  await expect(page.locator('.stp-diagram__tooltip')).toHaveCount(0);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${outputDir}init-review-decisions.png` });
});
