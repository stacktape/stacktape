import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './fixtures';
import { pressDeploy, readyToDeploy, toDeploy } from './sweep/deploy-walk';

/**
 * The Deploy and Live screens hold still: opening a part adds content below its head and moves nothing above or
 * beside it, and nothing opens by itself with an animation.
 */

// Playwright hides the scrollbars of a headless Chromium. Shown, they take room as on Windows and Linux, which is
// where a scrollbar that comes in makes the page narrower.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const STEADY_PARTS = [
  '.w-top-inner',
  'h1',
  '.w-run-head',
  '.r-run.is-live > .w-pane',
  'section[aria-label="Live"]',
  '.w-next-row',
  '.w-manage-head',
  '.w-check-head',
  '.w-deploy-side'
].join(', ');

type Box = { x: number; y: number; width: number };

/** Where every part that should hold still is, in page coordinates, by an id written on it the first time. */
const steadyParts = (page: Page) =>
  page.evaluate((selector) => {
    const boxes: Record<string, { x: number; y: number; width: number }> = {};
    for (const [index, element] of [...document.querySelectorAll<HTMLElement>(selector)].entries()) {
      const { x, y, width, height } = element.getBoundingClientRect();
      if (height === 0) continue;
      element.dataset.steady ??= `${element.tagName.toLowerCase()}.${element.className.split(' ')[0]}#${index}`;
      boxes[element.dataset.steady] = { x, y: y + window.scrollY, width };
    }
    return boxes;
  }, STEADY_PARTS);

/**
 * Opens and closes a part, and checks while it moves and after that every part above its control, or beside it, is
 * where it was to the pixel.
 */
const expectOpensInPlace = async (page: Page, toggle: Locator) => {
  await toggle.scrollIntoViewIfNeeded();
  const controlTop = (await toggle.boundingBox())!.y + (await page.evaluate(() => window.scrollY));
  const before = await steadyParts(page);
  const above = Object.entries(before).filter(([, box]) => box.y < controlTop);
  expect(above.length).toBeGreaterThan(0);
  const name = await toggle.textContent();
  for (const step of ['open', 'close']) {
    // oxlint-disable-next-line no-await-in-loop -- one click after the other
    await toggle.click();
    for (let frame = 0; frame < 8; frame += 1) {
      // oxlint-disable-next-line no-await-in-loop -- sampled while it opens
      await page.waitForTimeout(50);
      // oxlint-disable-next-line no-await-in-loop
      const now = await steadyParts(page);
      const moved = above.filter(([key, box]) => {
        const at = now[key] as Box | undefined;
        return at === undefined || at.x !== box.x || at.y !== box.y || at.width !== box.width;
      });
      expect(
        moved.map(([key]) => key),
        `${step} "${name}" moved what is above it`
      ).toEqual([]);
    }
  }
};

const liveRows = (page: Page) => page.locator('.w-next.is-quiet > .w-next-row');

test('Live: opening the steps, the delete command or a secret moves nothing above it, and a secret that can wait is the quiet last row', async ({
  page,
  startWizard
}) => {
  test.setTimeout(90_000);
  // The owner's window: the Live page fits it until the deploy's steps open.
  await page.setViewportSize({ width: 2560, height: 1305 });
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', gitHost: 'github' });
  await page.goto(wizard.url);
  await toDeploy(page);
  // The webhook secret is left out by the wizard; the person skips the Stripe key on top.
  await page.getByRole('button', { name: 'Skip STRIPE_SECRET_KEY' }).click();
  await expect(page.getByRole('button', { name: 'Add STRIPE_SECRET_KEY' })).toBeVisible();
  await readyToDeploy(page);
  await pressDeploy(page);
  await expect(page.getByRole('region', { name: 'Live' })).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(800);

  // A secret the person skipped asks for it with a button; one the Deploy step said can wait comes last, with its
  // reason, and opens from a quiet disclosure.
  const skipped = liveRows(page).filter({ hasText: 'Skipped secret' });
  await expect(skipped).toContainText("STRIPE_SECRET_KEY isn't saved in AWS.");
  await expect(skipped.locator('.stp-ui-button', { hasText: 'How to add it' })).toBeVisible();
  const later = liveRows(page).last();
  await expect(later).toContainText('Optional secret');
  await expect(later).toContainText("STRIPE_WEBHOOK_SECRET isn't needed yet. Only webhooks need this.");
  await expect(later).not.toContainText('Skipped');
  await expect(later.locator('.stp-ui-button')).toHaveCount(0);
  await expect(liveRows(page).filter({ hasText: 'STRIPE_WEBHOOK_SECRET' })).toHaveCount(1);
  await later.getByRole('button', { name: 'How to add it' }).click();
  await expect(later).toContainText("STRIPE_WEBHOOK_SECRET: $Secret('stripe_webhook_secret')");
  await later.getByRole('button', { name: 'How to add it' }).click();

  const fits = await page.evaluate(
    () => document.documentElement.scrollHeight <= document.documentElement.clientHeight
  );
  expect(fits, 'the Live page fits the window before anything opens, so a scrollbar would come in').toBe(true);
  await expectOpensInPlace(page, page.getByRole('button', { name: 'View steps and log' }));
  await expectOpensInPlace(page, skipped.getByRole('button', { name: 'How to add it' }));
  await expectOpensInPlace(page, later.getByRole('button', { name: 'How to add it' }));
  await expectOpensInPlace(page, page.getByRole('button', { name: /^Delete (command|steps)$/ }));
});

test('Deploy: every part that opens moves nothing above it', async ({ page, startWizard }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 2560, height: 1305 });
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', gitHost: 'github' });
  await page.goto(wizard.url);
  await toDeploy(page);
  await page.waitForTimeout(800);
  const toggles = await page.locator('button[aria-expanded]').filter({ visible: true }).all();
  expect(toggles.length).toBeGreaterThan(2);
  for (const toggle of toggles) {
    // oxlint-disable-next-line no-await-in-loop -- one part after another
    await expectOpensInPlace(page, toggle);
  }
});

/**
 * Notes, on every load of the page, the Secrets section's height in each frame of the Deploy page's first 600 ms on
 * screen. A new Deploy page (a reload, or coming back from Review) starts a new record.
 */
const recordSecretsOnArrival = (page: Page) =>
  page.addInitScript(() => {
    const record = window as unknown as { secretsHeights?: number[]; secretsOpen?: boolean };
    let shown: Element | null = null;
    let shownAt = 0;
    const frame = () => {
      const deploy = document.querySelector('.w-deploy');
      if (deploy !== shown) {
        shown = deploy;
        shownAt = 0;
        record.secretsHeights = [];
      }
      if (deploy !== null && getComputedStyle(deploy).visibility === 'visible') {
        const now = performance.now();
        if (shownAt === 0) shownAt = now;
        const section = document.getElementById('deploy-secrets');
        if (now - shownAt <= 600 && section !== null) {
          record.secretsHeights!.push(Math.round(section.getBoundingClientRect().height));
          record.secretsOpen = section.classList.contains('is-open');
        }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });

const expectSecretsStill = async (page: Page, when: string) => {
  await page.locator('#deploy-secrets').waitFor();
  await page.waitForTimeout(900);
  const { heights, isOpen } = await page.evaluate(() => {
    const record = window as unknown as { secretsHeights?: number[]; secretsOpen?: boolean };
    return { heights: record.secretsHeights ?? [], isOpen: record.secretsOpen };
  });
  expect(heights.length, `frames recorded ${when}`).toBeGreaterThan(10);
  expect(isOpen, `Secrets is open ${when}`).toBe(true);
  expect(new Set(heights).size, `Secrets' height in the first 600 ms ${when}: ${heights.join(', ')}`).toBe(1);
};

test('Deploy: Secrets is open from the first frame the page shows, with no animation, also after a reload and on coming back', async ({
  page,
  startWizard
}) => {
  test.setTimeout(60_000);
  await recordSecretsOnArrival(page);
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await toDeploy(page);
  await expectSecretsStill(page, 'from Review');

  await page.reload();
  await expectSecretsStill(page, 'after a reload');

  await page
    .getByRole('navigation', { name: 'Wizard steps' })
    .getByRole('button', { name: /^Review/ })
    .click();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expectSecretsStill(page, 'on coming back from Review');

  // A change the person makes still moves: "Close" folds it over a few frames.
  const content = page.locator('#deploy-secrets-content');
  await page.getByRole('button', { name: 'Close secrets' }).click();
  const heights: number[] = [];
  for (let frame = 0; frame < 6; frame += 1) {
    // oxlint-disable-next-line no-await-in-loop -- sampled while it closes
    heights.push((await content.boundingBox())?.height ?? 0);
    // oxlint-disable-next-line no-await-in-loop
    await page.waitForTimeout(30);
  }
  expect(
    heights.some((height) => height > 0 && height < heights[0]!),
    `closing heights ${heights.join(', ')}`
  ).toBe(true);
});

/**
 * Notes, from the first moment of every load, any password field the page ever has, however briefly: a browser offers
 * to save what was typed into one.
 */
const watchForPasswordFields = (page: Page) =>
  page.addInitScript(() => {
    const record = window as unknown as { passwordFields?: string[] };
    record.passwordFields = [];
    const look = () => {
      for (const field of document.querySelectorAll('input[type="password"]')) {
        record.passwordFields!.push(field.outerHTML.slice(0, 160));
      }
    };
    new MutationObserver(look).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['type']
    });
  });

/** No password field so far, and every field on the page asks browsers and password managers for nothing. */
const expectNoBrowserOffers = async (page: Page, where: string) => {
  const found = await page.evaluate(() => {
    const record = window as unknown as { passwordFields?: string[] };
    const fields = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].filter(
      (field) =>
        !(field instanceof HTMLInputElement && ['radio', 'checkbox', 'hidden'].includes(field.type)) &&
        // The editor's own input: Monaco sets autocomplete, autocorrect and spellcheck off itself.
        field.closest('.monaco-editor') === null &&
        // A short list's select: read-only, nothing can be typed into it.
        !(field.getAttribute('aria-readonly') === 'true' && field.getAttribute('inputmode') === 'none')
    );
    return {
      passwords: record.passwordFields ?? [],
      loud: fields
        .filter(
          (field) =>
            field.getAttribute('autocomplete') !== 'off' ||
            field.getAttribute('spellcheck') !== 'false' ||
            field.getAttribute('autocorrect') !== 'off' ||
            !['off', 'none'].includes(field.getAttribute('autocapitalize') ?? '') ||
            !field.hasAttribute('data-1p-ignore') ||
            field.getAttribute('data-lpignore') !== 'true' ||
            !field.hasAttribute('data-bwignore') ||
            field.getAttribute('data-form-type') !== 'other'
        )
        .map((field) => field.getAttribute('aria-label') ?? field.id ?? field.outerHTML.slice(0, 80)),
      count: fields.length
    };
  });
  expect(found.passwords, `password fields ${where}`).toEqual([]);
  expect(found.loud, `fields that browsers may offer to fill or save ${where}`).toEqual([]);
  return found.count;
};

test('no field in the wizard is a password field or invites the browser to save or fill it, from AWS keys to the account to Live', async ({
  page,
  startWizard
}) => {
  test.setTimeout(90_000);
  await watchForPasswordFields(page);
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', aws: 'no-credentials' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page.getByRole('button', { name: /^Go to Review/ }).click({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: / on AWS$/ })).toBeVisible({ timeout: 15_000 });
  await expectNoBrowserOffers(page, 'on Review');
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // The company sign-in's address, typed and left.
  await page.locator('label.stp-ui-radio', { hasText: /Through my company/ }).click();
  await page.getByRole('textbox', { name: 'SSO start URL' }).fill('acme.awsapps.com');
  await expectNoBrowserOffers(page, 'with the company sign-in open');
  // An access key: its secret shows as dots, in a text field.
  await page.locator('label.stp-ui-radio', { hasText: /With an access key/ }).click();
  await page.getByRole('textbox', { name: 'Access key ID' }).fill('AKIAIOSFODNN7EXAMPLE');
  const secretKey = page.getByRole('textbox', { name: 'Secret access key' });
  await secretKey.fill('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
  await expect(secretKey).toHaveAttribute('type', 'text');
  expect(await secretKey.evaluate((field) => getComputedStyle(field).getPropertyValue('-webkit-text-security'))).toBe(
    'disc'
  );
  await expectNoBrowserOffers(page, 'with an access key typed');
  await page.getByRole('button', { name: 'Use this key' }).click();
  await expect(page.locator('#deploy-aws')).toHaveClass(/\bis-ready\b/, { timeout: 15_000 });

  // The stage, and every secret, typed.
  await page.getByRole('textbox', { name: 'Stage' }).fill('dev');
  const secret = page.getByRole('textbox', { name: 'Value for STRIPE_SECRET_KEY', exact: true });
  await secret.fill('sk_test_51NxExampleExample');
  await expect(secret).toHaveAttribute('type', 'text');
  expect(await secret.evaluate((field) => getComputedStyle(field).getPropertyValue('-webkit-text-security'))).toBe(
    'disc'
  );
  // Shown on request, it is the same field, without the dots.
  await page.getByRole('button', { name: 'Show STRIPE_SECRET_KEY' }).click();
  expect(await secret.evaluate((field) => getComputedStyle(field).getPropertyValue('-webkit-text-security'))).toBe(
    'none'
  );
  await page.getByRole('button', { name: 'Hide STRIPE_SECRET_KEY' }).click();
  expect(await expectNoBrowserOffers(page, 'with the secrets typed')).toBeGreaterThan(2);

  // A Stacktape account: its email, its password and the emailed code.
  await page
    .getByRole('button', { name: /^Deploy to / })
    .filter({ visible: true })
    .first()
    .click();
  const modal = page.locator('.w-account-modal');
  await modal.getByLabel('Email', { exact: true }).fill('ada@example.com');
  const password = modal.getByLabel('Password');
  await password.fill('a long enough password');
  await expect(password).toHaveAttribute('type', 'text');
  await expect(modal.getByLabel('Email', { exact: true })).toHaveAttribute('inputmode', 'email');
  await expectNoBrowserOffers(page, 'with the account form filled');
  await password.press('Enter');
  const code = modal.getByLabel('6-digit code');
  await expect(code).toBeVisible();
  await expect(code).toHaveAttribute('inputmode', 'numeric');
  await expectNoBrowserOffers(page, 'at the emailed code');
  await code.fill('424242');
  await code.press('Enter');

  await expect(page.getByRole('heading', { name: 'Your app is live' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'View steps and log' }).click();
  await page.getByRole('tab', { name: /^Log/ }).click();
  await page.getByRole('searchbox', { name: 'Search deploy log' }).fill('stack');
  await expectNoBrowserOffers(page, 'on Live with the log searched');
});
