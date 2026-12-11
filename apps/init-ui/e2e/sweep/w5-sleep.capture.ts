import {
  fillSecrets,
  openTip,
  closeTip,
  continueToDeploy,
  deployButton,
  isReady,
  targetChecked,
  toReview
} from './deploy-walk';
import { journey } from './shoot';
import { pause } from './walk';

/** "Sleep when unused", from the choice on Review to the live screen. */
const { flow } = journey('w5-sleep');

flow('Sleep when unused', { project: 'full-stack-fastapi', account: 'signed-out', agents: [] }, async (context) => {
  const { page, start, shoot } = context;
  const row = page.locator('.rv-choice').filter({ hasText: 'Sleep when unused' });
  const totals = page.locator('.w-summary-totals');
  await start();
  await toReview(page);
  await page.locator('.rv-row .rv-price').first().waitFor({ timeout: 15_000 });
  await pause(page, 1500);
  await row.scrollIntoViewIfNeeded();
  await shoot({
    title: 'Review with sleep off',
    note: 'A Python API, its frontend and a Postgres database, as the analysis leaves it.',
    viewportOnly: true
  });
  await shoot({
    title: 'What sleep does',
    note: 'They opened the help mark beside “Sleep when unused”.',
    overlay: true,
    hover: true,
    reach: () => openTip(context, row.locator('.w-info'))
  });
  await closeTip(context);
  await shoot({
    title: 'Review with sleep on',
    note: 'They chose On for “Sleep when unused”.',
    viewportOnly: true,
    reach: async () => {
      await row.locator('label', { hasText: /^On/ }).click();
      await page.locator('.rv-total-asleep').waitFor();
      await row.scrollIntoViewIfNeeded();
    }
  });
  await shoot({
    title: 'The price of a stage that sleeps',
    note: 'They scrolled back to the cost.',
    viewportOnly: true,
    reach: () => page.locator('.rv-total').evaluate((element) => element.scrollIntoView({ block: 'center' }))
  });
  await shoot({
    title: 'Deploy of a stage that sleeps',
    note: 'The stage is called dev, so it sleeps when unused.',
    reach: async () => {
      await continueToDeploy(page);
      await targetChecked(page);
      await totals.filter({ hasText: 'asleep', visible: true }).waitFor();
    }
  });
  const stage = page.getByRole('textbox', { name: 'Stage' });
  await shoot({
    title: 'Deploy of a production stage',
    note: 'They typed production as the stage, which never sleeps.',
    reach: async () => {
      await stage.fill('production');
      await totals.filter({ hasText: 'Off for this stage', visible: true }).waitFor();
      await targetChecked(page);
    }
  });
  await shoot({
    title: 'Why a production stage does not sleep',
    note: 'They opened the help mark beside “Off for this stage”.',
    overlay: true,
    hover: true,
    reach: () => openTip(context, page.getByRole('button', { name: 'About sleep' }).filter({ visible: true }).first())
  });
  await closeTip(context);
  await shoot({
    title: 'Live stage that sleeps',
    note: 'They deployed the stage dev.',
    reach: async () => {
      await stage.fill('dev');
      await targetChecked(page);
      await fillSecrets(page);
      await isReady(page);
      await deployButton(page).click();
      await page.getByRole('heading', { name: 'Your app is live' }).waitFor({ timeout: 30_000 });
    }
  });
  await shoot({
    title: 'What sleep does, on Live',
    note: 'They opened the help mark beside “After 30 minutes”.',
    overlay: true,
    hover: true,
    reach: () => openTip(context, page.getByRole('button', { name: 'About sleep' }).filter({ visible: true }).first())
  });
});
