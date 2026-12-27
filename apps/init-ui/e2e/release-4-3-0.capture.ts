import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { test } from './fixtures';
import { choose, toDeploy, toReview } from './sweep/deploy-walk';

// The two pictures of the wizard for the 4.3.0 release post, 1440 px wide:
// - `init-resources.png`: Review of a small Docker Compose project with one resource opened, so the picture shows the
//   price of every resource and the file and line one of them comes from;
// - `init-aws-sign-in.png`: the Deploy step on a computer without AWS credentials, with the three ways to sign in beside
//   what the deploy creates and costs.
// Scans are recorded and AWS is a local fake. Run with
// `pnpm --filter @stacktape/init-ui run capture release-4-3-0`.
const outputDir = fileURLToPath(new URL('../../website/media/out/release-4-3-0/', import.meta.url));

// The narrowest window that shows every resource name whole, so the text stays readable at the width of a blog post.
test.use({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1.125 });

const shoot = async (page: Page, name: string) => {
  await page.addStyleTag({ content: '* { scrollbar-width: none !important; }' });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  // No hover highlight on whatever ends up under the pointer.
  await page.mouse.move(0, 0);
  await expect(page.locator('.stp-diagram__tooltip')).toHaveCount(0);
  await page.screenshot({ path: `${outputDir}${name}.png`, animations: 'disabled', caret: 'hide' });
};

test('Review: every resource with its price and why it is there', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'compose-app', projectName: 'my-app' });
  await page.goto(wizard.url);
  await toReview(page);
  await expect(page.locator('.rv-skeleton')).toHaveCount(0, { timeout: 15_000 });
  await page.locator('[data-iso-kind="node"][data-iso-id="cache"]').click();
  await expect(page.locator('.rv-item[data-open] .rv-resource')).toBeVisible();
  await page.waitForTimeout(800);
  // Opening a resource scrolls the list to it; the picture starts at the first resource.
  await page
    .locator('.rv-item')
    .first()
    .evaluate((item) => item.scrollIntoView({ block: 'end' }));
  await shoot(page, 'init-resources');
});

test('Deploy: three ways to sign in to AWS', async ({ page, startWizard }) => {
  // Tall enough for the whole list of steps.
  await page.setViewportSize({ width: 1280, height: 970 });
  const wizard = await startWizard({
    project: 'saas-starter',
    account: 'signed-out',
    agents: ['claude-code'],
    gitHost: 'github',
    aws: 'no-credentials',
    awsBrowser: 'held'
  });
  await page.goto(wizard.url);
  await toDeploy(page);
  await choose(page, /Sign in with your browser/);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);
  await shoot(page, 'init-aws-sign-in');
});
