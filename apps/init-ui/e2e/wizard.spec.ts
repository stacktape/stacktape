import { expect, type Page } from '@playwright/test';
import { test } from './fixtures';

/** Starts the analysis, skips the reveal once it plays, and waits for Review. */
const analyzeAndReview = async (page: Page) => {
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page.getByRole('button', { name: /^Skip/ }).click({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: / on AWS$/ })).toBeVisible({ timeout: 15_000 });
};

/** The faint notes after each resource's key line in the configuration file. */
const labels = (page: Page) => page.locator('#config-file .ws-editor-label');

/** The status line under the configuration file. */
const editorStatus = (page: Page) => page.locator('#config-file .ws-editor-status');

const continueToDeploy = async (page: Page) => {
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /deploy/i })).toBeVisible();
};

/** The read-only target check runs by itself; where it deploys turns ready once it has answered. */
const waitForTarget = async (page: Page) => {
  await expect(page.locator('#deploy-aws')).toHaveClass(/\bis-ready\b/, { timeout: 10_000 });
};

/** The ui-react radio hides its input; the label is what gets clicked. */
const choose = (page: Page, name: RegExp) => page.locator('label.stp-ui-radio', { hasText: name }).click();

const secretField = (page: Page, variable: string) =>
  page.getByRole('textbox', { name: `Value for ${variable}`, exact: true });

/** Types a value into every secret that has none yet. */
const fillSecrets = async (page: Page) => {
  for (const field of await page.getByRole('textbox', { name: /^Value for / }).all()) {
    // oxlint-disable-next-line no-await-in-loop -- one field after another, as a person types.
    if ((await field.inputValue()) === '') await field.fill('some-value');
  }
};

/** Opens the choice of when the database migration runs. */
const openMigrations = (page: Page) => page.getByRole('button', { name: 'Change database migrations' }).click();

const liveHeading = (page: Page) => page.getByRole('heading', { name: 'Your app is live' });

/** The offer of a Stacktape account on the Deploy step and after a failed deploy. */
const accountBox = (page: Page) => page.locator('.w-account');

/** What the page names as the next thing to do: in the summary beside the list, or in the bar on a narrow screen. */
const nextStep = (page: Page) => page.locator('.w-bar-next').filter({ visible: true });

/** The AWS account control: the profile, and the account it signs in to. */
const accountControl = (page: Page) => page.getByTestId('aws-target-switch');

/** The configuration as the session would write it now. */
const configYaml = (page: Page) =>
  page.evaluate(async () => {
    const state = (await (await fetch('/api/state')).json()) as { composition?: { configText?: { yaml?: string } } };
    return state.composition?.configText?.yaml ?? '';
  });

/** The configuration as edited by hand. */
const editedYaml = (page: Page) =>
  page.evaluate(async () => {
    const state = (await (await fetch('/api/state')).json()) as { configEdit?: { yaml?: string } };
    return state.configEdit?.yaml ?? '';
  });

const deployButton = (page: Page) => page.getByRole('button', { name: /^(Deploy to|Update) / });

/** Starts noting whether the AWS account section shows "Checking…" at any moment from now on. */
const watchForChecking = (page: Page) =>
  page.evaluate(() => {
    const section = document.getElementById('deploy-aws');
    const flags = window as unknown as { sawChecking?: boolean };
    flags.sawChecking = false;
    if (section === null) return;
    new MutationObserver(() => {
      if (/Checking/.test(section.textContent ?? '')) flags.sawChecking = true;
    }).observe(section, { subtree: true, childList: true, characterData: true });
  });

const sawChecking = (page: Page) =>
  page.evaluate(() => (window as unknown as { sawChecking?: boolean }).sawChecking === true);

test('a first deploy goes from analysis to a live URL, with settings, secrets and the migration resolved in the page', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', deploy: 'held' });
  await page.goto(wizard.url);
  // The first screen promises that analyzing creates nothing.
  await expect(page.getByText(/Analyzing doesn't change any files or create anything on AWS/)).toBeVisible();
  // The four steps are stops on a track in the header; the current one is marked for assistive technology.
  await expect(page.getByRole('navigation', { name: 'Wizard steps' }).locator('[aria-current="step"]')).toContainText(
    'Analyze'
  );
  await analyzeAndReview(page);

  await expect(page.getByRole('heading', { name: 'saas-starter on AWS' })).toBeVisible();
  await expect(page.getByText('A Next.js app, using a Postgres database.')).toBeVisible();
  // Each resource's key line in stacktape.yml ends in a faint note: what it is and what it costs.
  await expect(labels(page).filter({ hasText: 'Postgres database' })).toContainText(/\$\d+\/mo/);

  // Nothing picked, the panel beside the picture is the monthly estimate and a row per resource with its size and price.
  const overview = page.getByRole('complementary', { name: 'Overview' });
  await expect(overview.getByRole('region', { name: 'Estimated monthly cost' })).toContainText(/\$\d+/);
  const databaseRow = overview
    .getByRole('list', { name: 'Resources' })
    .getByRole('button', { name: /Postgres database/ });
  // What the money buys, and that the database has a public address: the word the picture's mark uses.
  await expect(databaseRow).toContainText('t4g.small · 20 GB · public');
  await expect(databaseRow).toContainText(/\$\d+\/mo/);
  // A row opens that resource's settings: real AWS sizes, each with its own monthly price, AWS's names beside ours.
  await databaseRow.click();
  const database = page.getByRole('complementary', { name: 'Postgres database settings' });
  await expect(database).toContainText('Multi-AZ');
  // What the price is made of is one help mark away, not a list in the panel.
  await expect(database).not.toContainText('Instance db.t4g.small');
  await database.getByRole('button', { name: 'About this estimate' }).hover();
  await expect(page.locator('.rv-breakdown')).toContainText('Instance db.t4g.small');
  await page.mouse.move(0, 0);
  await expect(database.locator('label.stp-ui-radio', { hasText: 'db.t4g.micro' })).toContainText(/\$\d+\/mo/);
  const before = await page.locator('.w-bar-amount').textContent();
  // A bigger instance is written to stacktape.yml, and the total follows.
  await database.locator('label.stp-ui-radio', { hasText: 'db.t4g.medium' }).click();
  await expect(page.locator('.monaco-editor .view-line', { hasText: 'instanceSize: db.t4g.medium' })).toBeVisible();
  await expect(page.locator('.w-bar-amount')).not.toHaveText(before ?? '');
  // Each other option says what it adds; going private adds the access server to the picture.
  await expect(database.getByRole('tab', { name: /Private network/ })).toContainText(/\+\$\d/);
  await database.getByRole('tab', { name: /Private network/ }).click();
  await expect(page.locator('[data-iso-kind="node"][data-iso-id="databaseBastion"]')).toBeVisible();
  // The size picked before going private stays.
  await expect(page.locator('.monaco-editor .view-line', { hasText: 'instanceSize: db.t4g.medium' })).toBeVisible();
  await database.getByRole('button', { name: 'All resources' }).click();
  // Secrets and migrations wait for the Deploy step, where they can be resolved.
  await expect(page.getByText('secrets your app reads')).toHaveCount(0);

  await page.getByRole('combobox', { name: 'Region' }).click();
  await page.getByRole('option', { name: /us-east-1/ }).click();
  await expect(page.locator('.monaco-editor .view-line', { hasText: 'region: us-east-1' })).toBeVisible();

  // The session survives a reload on its cookie; the one-time token is long gone from the address bar.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save and continue' })).toBeVisible();
  await continueToDeploy(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Deploy to dev' })).toBeVisible();
  await waitForTarget(page);
  // A new stack needs no words under the three controls; only a stack that is already there does.
  await expect(page.locator('#deploy-aws .w-target-line')).toHaveCount(0);
  // Where it deploys is three controls, never a line of facts: the account by its profile and alias, then its ID.
  await expect(accountControl(page)).toContainText('default');
  await expect(accountControl(page)).toContainText('acme-dev');
  await expect(accountControl(page)).toContainText('4815 1623 4200');
  await expect(page.locator('#deploy-aws')).toContainText('Signed in as IAM user dev');
  await expect(page.locator('#deploy-aws')).toContainText('us-east-1');
  await expect(page.getByRole('textbox', { name: 'Stage' })).toHaveValue('dev');
  // The summary names the one thing left, and the Deploy button goes to it instead of being off.
  await expect(nextStep(page)).toContainText('Next: enter STRIPE_SECRET_KEY');
  await deployButton(page).click();
  await expect(secretField(page, 'STRIPE_SECRET_KEY')).toBeFocused();
  // Review stays one click away in the header while on Deploy.
  await expect(
    page.getByRole('navigation', { name: 'Wizard steps' }).getByRole('button', { name: /Review/ })
  ).toBeVisible();

  // The secrets are one list. The app's own session key already holds a random value, never shown.
  await expect(secretField(page, 'AUTH_SECRET')).not.toHaveValue('');
  await expect(page.locator('#secret-auth_secret')).toContainText('Random');
  // A webhook signing key the app can start without is left out of the file; Add puts it in, Skip takes it out.
  await expect(secretField(page, 'STRIPE_WEBHOOK_SECRET')).toHaveCount(0);
  expect(await configYaml(page)).not.toContain('STRIPE_WEBHOOK_SECRET');
  await page.getByRole('button', { name: 'Add STRIPE_WEBHOOK_SECRET' }).click();
  await expect(secretField(page, 'STRIPE_WEBHOOK_SECRET')).toBeVisible();
  expect(await configYaml(page)).toContain("$Secret('stripe_webhook_secret')");
  await expect(secretField(page, 'STRIPE_WEBHOOK_SECRET')).toBeFocused();
  await page.getByRole('button', { name: 'Skip STRIPE_WEBHOOK_SECRET' }).click();
  await expect(secretField(page, 'STRIPE_WEBHOOK_SECRET')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add STRIPE_WEBHOOK_SECRET' })).toBeFocused();
  // The row stays where it was, and so does the focus.
  await page.getByRole('button', { name: 'Skip STRIPE_SECRET_KEY' }).click();
  await expect(page.getByRole('button', { name: 'Add STRIPE_SECRET_KEY' })).toBeFocused();
  await expect(page.locator('.w-secret').first()).toHaveAttribute('id', 'secret-stripe_secret_key');
  await page.getByRole('button', { name: 'Add STRIPE_SECRET_KEY' }).click();
  await expect(secretField(page, 'STRIPE_SECRET_KEY')).toBeFocused();
  await secretField(page, 'STRIPE_SECRET_KEY').fill('sk_test_123');
  // Nothing is saved before the deploy; the page says the click saves them.
  await expect(page.getByText('This saves 2 secrets first.').filter({ visible: true })).toBeVisible();
  // The migration has its answer already: a Next.js site runs it as a release command, and the file says so.
  await expect(page.locator('#deploy-migrations')).toContainText(
    'Each deploy runs npx drizzle-kit migrate before going live'
  );
  expect(await configYaml(page)).toContain('releaseCommand: npx drizzle-kit migrate');
  // Another choice rewrites the file, and the stack is checked again for it. The page keeps the last answer
  // meanwhile: the account section never drops back to checking.
  await watchForChecking(page);
  await openMigrations(page);
  await choose(page, /Right after each deploy/);
  await expect.poll(() => configYaml(page)).not.toContain('releaseCommand');
  await choose(page, /Before each deploy goes live/);
  await expect.poll(() => configYaml(page)).toContain('releaseCommand: npx drizzle-kit migrate');
  await waitForTarget(page);
  expect(await sawChecking(page)).toBe(false);
  // Ready, the summary says what the click creates, where, what it costs and how long it takes.
  const summary = page.getByRole('region', { name: 'Deploy summary' });
  await expect(summary).toContainText('saas-starter-dev');
  await expect(summary).toContainText('acme-dev · us-east-1');
  // Private network was chosen on Review, so the access server is part of it.
  await expect(summary).toContainText('Next.js site');
  await expect(summary).toContainText('Postgres database');
  await expect(summary).toContainText('Database access server');
  await expect(summary).toContainText(/\$\d+\/month \+ usage/);
  await expect(summary).toContainText('12-18 minutes');

  await deployButton(page).click();
  await expect(page.getByRole('heading', { name: 'Deploying to dev' })).toBeVisible();
  // The reviewed diagram fills in as AWS creates it; one clock for the deploy, and the tab question is answered.
  await expect(page.locator('.stp-diagram__node[data-progress]').first()).toBeVisible();
  const progress = page.getByRole('complementary', { name: 'Deploy progress' });
  await expect(progress).toContainText('Creating AWS resources');
  await expect(page.getByText(/You can close this tab/)).toBeVisible();
  await expect(page.locator('[aria-current="step"]')).toContainText('Deploy');
  // The held deploy waits on the database: the AWS resource it waits for is named, and all of them are a click away.
  const databaseGroup = progress.getByRole('region', { name: 'Postgres database' });
  await expect(databaseGroup).toContainText('RDS DB instance');
  await databaseGroup.getByRole('button', { name: /Postgres database/ }).click();
  await expect(databaseGroup.getByRole('list', { name: 'AWS resources for Postgres database' })).toContainText(
    'MainDatabaseDbInstance'
  );
  // The network and roles every part uses are their own group, done before the parts that need them.
  await expect(progress.getByRole('region', { name: 'Shared resources' })).toContainText(/\d+ done/);
  // The log is one tab away: a section per phase, each resource where it happened, and a search that narrows it.
  await progress.getByRole('tab', { name: /^Log/ }).click();
  const log = progress.getByRole('log', { name: 'Deploy log' });
  await expect(log).toContainText('Creating MainDatabaseDbInstance');
  await progress.getByRole('searchbox', { name: 'Search deploy log' }).fill('DbInstance');
  await expect(log.locator('.r-line')).toHaveCount(1);
  wizard.release('deploy');

  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  // What the deploy did stays one click away under the live app.
  await page.getByRole('button', { name: /View steps and log/ }).click();
  await expect(page.locator('#deploy-details').getByRole('region', { name: 'Postgres database' })).toContainText(
    'done'
  );
  // Adding Stacktape to the coding agent says what it gives, then what to ask it.
  const agentRow = page.getByRole('region', { name: 'Add Stacktape to Claude Code' });
  await agentRow.getByRole('button', { name: 'Add to Claude Code' }).click();
  await expect(agentRow).toContainText('Deploy my latest changes to dev');
  await expect(page.getByRole('link', { name: 'Open app' })).toHaveAttribute('href', /stacktape-app\.com/);
  // The region picked for this deploy is in the file now, so the next deploy's command needs only the stage.
  await expect(page.locator('.w-lede')).toContainText('us-east-1');
  await expect(page.locator('.stp-ui-command-line').first()).toContainText('stacktape deploy --stage dev');
  // Deployed signed in: the stage is already in the Console, so the page links there and offers nothing.
  await expect(page.getByRole('region', { name: 'Stacktape Console' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open in the Console' })).toHaveAttribute(
    'href',
    /\/projects\/saas-starter\/dev\/overview$/
  );
});

test('Review lists resources in one order, adds its rows up to the total, and a resource panel hands the keyboard back', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', deploy: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);

  // What people open first, then where the data lives; never by price.
  const rows = page.getByRole('list', { name: 'Resources' });
  await expect(rows.locator('button.rv-row')).toHaveText([/Next\.js site/, /Postgres database/]);
  // The estimate is what the rows add up to, the stored secrets among them.
  await expect(rows).toContainText(/\d+ secrets?/);
  await expect(rows.locator('.rv-price').last()).toContainText(/\$\d/);
  const amounts = await rows.locator('.rv-price').allTextContents();
  const sum = amounts.reduce((total, text) => total + Number(/\$(\d+)/.exec(text)?.[1] ?? 0), 0);
  await expect(page.getByRole('region', { name: 'Estimated monthly cost' })).toContainText(
    new RegExp(`\\$${sum}\\s*/mo`)
  );

  // The wheel over the picture scrolls the page it is on, not the picture.
  const pane = page.locator('.ws-left');
  await page.locator('.rv-diagram-canvas').hover();
  await page.mouse.wheel(0, 240);
  await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  // Opened from the keyboard, a resource's panel has the keyboard at its way back.
  const databaseRow = rows.getByRole('button', { name: /Postgres database/ });
  await databaseRow.focus();
  await page.keyboard.press('Enter');
  const database = page.getByRole('complementary', { name: 'Postgres database settings' });
  await expect(database.getByRole('button', { name: 'All resources' })).toBeFocused();
  // The file says `deletionProtection: production`, and so does the control.
  await expect(database.getByRole('tablist', { name: 'Block deleting' }).locator('[aria-selected="true"]')).toHaveText(
    /Production/
  );
  await database.locator('label.stp-ui-radio', { hasText: 'db.t4g.micro' }).click();
  await expect(page.locator('.monaco-editor .view-line', { hasText: 'instanceSize: db.t4g.micro' })).toBeVisible();
  // Escape goes back, to the row the panel was opened from; a cheaper database has not moved it.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary', { name: 'Overview' })).toBeVisible();
  await expect(rows.getByRole('button', { name: /Postgres database/ })).toBeFocused();
  await expect(rows.locator('button.rv-row')).toHaveText([/Next\.js site/, /Postgres database/]);
});

test('stacktape.yml is editable with schema help, settings write into hand edits, and reset brings the generated file back', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  // No instructions over the code: the status line says the file is valid and how to get help.
  await expect(editorStatus(page)).toContainText('Valid');
  await expect(editorStatus(page)).toContainText('Hover a key for docs');

  const editor = page.locator('.monaco-editor').first();
  await expect(editor).toBeVisible({ timeout: 15_000 });
  // Hovering a key shows the Stacktape schema's documentation, served by the CLI on loopback under the strict CSP.
  await expect(async () => {
    await editor
      .locator('.view-line span', { hasText: /^projectName$/ })
      .first()
      .hover();
    await expect(page.locator('.monaco-hover').first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });

  await page.mouse.move(0, 0);
  await editor.locator('.view-line').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n# tuned by hand\n');
  await expect(editorStatus(page)).toContainText('Discard edits');
  // The edit can be read against the generated file.
  await editorStatus(page).getByRole('button', { name: 'Show changes' }).click();
  await expect(page.locator('#config-file .monaco-diff-editor')).toBeVisible();
  await expect(page.locator('#config-file .monaco-diff-editor')).toContainText('# tuned by hand');
  await editorStatus(page).getByRole('button', { name: 'Hide changes' }).click();
  await expect(page.locator('.monaco-editor .view-line', { hasText: '# tuned by hand' })).toBeVisible();
  // A setting changed now is written into the edited text, which keeps the hand edit.
  await page
    .getByRole('complementary', { name: 'Overview' })
    .getByRole('button', { name: /Postgres database/ })
    .click();
  const database = page.getByRole('complementary', { name: 'Postgres database settings' });
  await database.getByRole('switch', { name: 'Standby copy' }).click();
  await expect(page.locator('.monaco-editor .view-line', { hasText: 'multiAz: true' })).toBeVisible();
  await expect(editorStatus(page)).toContainText('Discard edits');
  await editor.locator('.view-line').first().click();
  await page.keyboard.press('Control+End');
  await expect(page.locator('.monaco-editor .view-line', { hasText: '# tuned by hand' })).toBeVisible();
  // Going private changes lines the edit did not touch: it goes into the edited file too.
  await database.getByRole('tab', { name: /Private network/ }).click();
  await expect(page.locator('.monaco-editor .view-line', { hasText: 'accessibilityMode: vpc' })).toBeVisible();
  await expect(editorStatus(page)).toContainText('Discard edits');

  // Discarding is at once, and can be undone.
  await editorStatus(page).getByRole('button', { name: 'Discard edits', exact: true }).click();
  await expect(editorStatus(page)).toContainText('Edits discarded');
  await editorStatus(page).getByRole('button', { name: 'Undo' }).click();
  await expect(editorStatus(page)).toContainText('Discard edits');
  await editor.locator('.view-line').first().click();
  await page.keyboard.press('Control+End');
  await expect(page.locator('.monaco-editor .view-line', { hasText: '# tuned by hand' })).toBeVisible();
});

test('a hand edit takes nothing away from Deploy: the region and the migration are still chosen there', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await page.locator('#config-file .monaco-editor').first().locator('.view-line').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n# tuned by hand\n');
  await expect(editorStatus(page)).toContainText('Discard edits');
  await continueToDeploy(page);

  const migrations = page.locator('#deploy-migrations');
  await expect(migrations).toContainText('Each deploy runs npx drizzle-kit migrate before going live');
  expect(await editedYaml(page)).toContain('releaseCommand: npx drizzle-kit migrate');
  await migrations.getByRole('button', { name: /Change/ }).click();
  await choose(page, /Run manually/);
  await expect.poll(() => editedYaml(page)).not.toContain('releaseCommand');
  await page.getByRole('combobox', { name: 'Region' }).click();
  await page.getByRole('option', { name: /eu-central-1/ }).click();
  await expect.poll(() => editedYaml(page)).toContain('region: eu-central-1');
  // Neither change took the edit, or the other.
  const edited = await editedYaml(page);
  expect(edited).toContain('# tuned by hand');
  expect(edited).not.toContain('releaseCommand');
  await expect(migrations.getByRole('radio', { name: /Run manually/ })).toBeChecked();
});

test('a file with a problem cannot be deployed: the panel names the line, and fixing it opens the way', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  const continueButton = page.getByRole('button', { name: 'Save and continue' });
  await expect(continueButton).toBeEnabled();

  const editor = page.locator('#config-file .monaco-editor').first();
  await editor.locator('.view-line', { hasText: 'instanceSize' }).first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.insertText('instanceSizee: db.t4g.small');
  await expect(editorStatus(page)).toContainText("instanceSizee isn't a valid property here", { timeout: 20_000 });
  await expect(continueButton).toBeDisabled();
  // The picture and the price are those of the last file that worked, and say so.
  await expect(page.locator('.ws-review[data-outdated]')).toContainText('Showing last valid');
  // No file, no template.
  await page.getByRole('tab', { name: 'CloudFormation' }).click();
  await expect(page.locator('#config-file')).toContainText('Fix the file to see the template');

  // The button's own line leads to the place.
  await page.getByRole('button', { name: /^Go to error on line \d+$/ }).click();
  await expect(page.locator('#config-file .monaco-editor :focus')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.insertText('instanceSize: db.t4g.small');
  await expect(editorStatus(page)).toContainText('Valid', { timeout: 20_000 });
  await expect(continueButton).toBeEnabled();
});

test('the keyboard can leave the editor, and a half-width window gives it room', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  const editor = page.locator('#config-file .monaco-editor').first();
  await editor.locator('.view-line').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('# here');
  // While typing, Tab indents; Escape gives it back to the page.
  await page.keyboard.press('Tab');
  await expect(editorStatus(page)).toContainText('Discard edits');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(page.locator('#config-file .monaco-editor :focus')).toHaveCount(0);

  await page.setViewportSize({ width: 800, height: 900 });
  await page
    .locator('.ws-switch')
    .getByRole('tab', { name: /stacktape/ })
    .click();
  await expect.poll(async () => (await editor.boundingBox())?.height ?? 0).toBeGreaterThan(300);
});

test('stacktape.ts is edited with the stacktape types, saved as typed, and the template shows what it compiles to', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);

  // The CloudFormation template, compiled by the CLI on this machine, one resource's part at a time if picked in the
  // panel's head.
  await page.getByRole('tab', { name: 'CloudFormation' }).click();
  const group = page.locator('#config-file .ws-cf-select').filter({ visible: true });
  await expect(group).toContainText('All', { timeout: 20_000 });
  await group.click();
  await page.getByRole('option', { name: /mainDatabase.*Postgres database/ }).click();
  await expect(group).toContainText('mainDatabase');
  await expect(page.locator('#config-file .ws-cf-section')).toContainText('Postgres database');
  await expect(page.locator('#config-file .ws-cf-body .view-lines')).toContainText('AWS::RDS::DBParameterGroup');
  await expect(editorStatus(page)).toContainText('compiled locally without AWS');
  // A resource picked on the diagram is the one the template shows.
  await group.click();
  await page.getByRole('option', { name: /Whole template/ }).click();
  await expect(group).toContainText('All');
  await page.locator('[data-iso-kind="node"][data-iso-id="mainDatabase"]').click();
  await expect(group).toContainText('mainDatabase');

  // TypeScript, checked against the stacktape package's own types.
  await page.getByRole('tab', { name: 'stacktape.yml' }).click();
  await page.getByRole('tab', { name: /^(TypeScript|TS)$/ }).click();
  const editor = page.locator('#config-file .monaco-editor').first();
  await expect(editor.locator('.view-lines')).toContainText('defineConfig', { timeout: 20_000 });
  await expect(editorStatus(page)).toContainText('Valid', { timeout: 20_000 });
  await expect(async () => {
    await editor
      .locator('.view-line span', { hasText: /^RelationalDatabase$/ })
      .last()
      .hover();
    await expect(page.locator('.monaco-hover').first()).toContainText('relational (SQL) database', { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });

  // An edit is TypeScript from then on, and the file is saved exactly as typed.
  await page.mouse.move(0, 0);
  const protection = editor.locator('.view-line', { hasText: 'deletionProtection' }).first();
  // The first click can land while the picked resource's block is still scrolling into view.
  await protection.click();
  await page.waitForTimeout(300);
  await protection.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.type('deletionProtection: false,');
  await expect(editorStatus(page)).toContainText('Discard edits');
  await expect(page.getByText('Saves stacktape.ts')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save and continue' })).toBeEnabled({ timeout: 10_000 });
  await continueToDeploy(page);
  await expect(page.getByText('stacktape.ts', { exact: true }).first()).toBeVisible();
});

test('the first screen offers every analyzer, and the one picked runs the analysis', async ({ page, startWizard }) => {
  const analyzer = page.locator('.w-analyzer-select');
  const pickAnalyzer = async (name: RegExp) => {
    await analyzer.click();
    await page.getByRole('option', { name }).click();
  };

  // No coding agent on this machine: Stacktape analyzes without AI, and the agents it could use say they are missing.
  const plain = await startWizard({ project: 'go-clean-template', agents: [] });
  await page.goto(plain.url);
  await expect(analyzer).toContainText('Stacktape, without AI');
  await analyzer.click();
  await expect(page.getByRole('option', { name: /Claude Code.*Not installed/ })).toHaveAttribute(
    'aria-disabled',
    'true'
  );
  await page.keyboard.press('Escape');

  // Two agents: the recommended one, on the first model of its list, first; another agent, or none, is one pick away.
  const wizard = await startWizard({ project: 'saas-starter', agents: ['claude-code', 'codex'] });
  await page.goto(wizard.url);
  await expect(analyzer).toContainText('Claude Code');
  await expect(page.locator('.w-model-select')).toContainText('Opus 5.5');
  await pickAnalyzer(/^Codex/);
  await expect(page.locator('.w-model-select')).toContainText('GPT-6.2 Sol');
  await expect(page.getByText('Codex helps if needed.')).toBeVisible();
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await expect(page.getByRole('heading', { name: / on AWS$|^Writing/ })).toBeVisible({ timeout: 15_000 });
  const choice = await page.evaluate(
    async () => ((await (await fetch('/api/state')).json()) as { choice?: { agentId: string; modelId: string } }).choice
  );
  expect(choice).toEqual({ agentId: 'codex', modelId: 'gpt-6.2-sol' });
});

test('the analysis draws the project as a file tree, then ties each resource to the line that called for it, once', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();

  // While the agent reads: the project's real tree (names only), the file it is reading lit, the ones it read checked.
  const tree = page.getByRole('tree', { name: 'Project files' });
  await expect(tree.locator('[data-mark="reading"]')).toHaveAttribute('data-path', '.env.example');
  await expect(tree.locator('[data-path="package.json"][data-mark="read"]')).toBeVisible();
  // Of an environment file the agent gets the names, never the values.
  await expect(page.locator('.ws-status')).toContainText('Claude Code is reading only names in .env.example');
  await expect(page.locator('.ws-elapsed')).toHaveText(/^\d:\d\d of about 1 min$/);
  await expect(page.locator('.ws-tree-window .ws-window-meta')).toHaveText('55 files');
  // Folders say what they leave out, and folded ones how many files they hold (what fits is `file-tree.spec.ts`'s).
  await expect(tree.locator('[data-kind="more"]').first()).toHaveText(/^\+\d+ (more|folders?)/);
  await expect(tree.locator('[data-kind="directory"][aria-expanded="false"]').first()).toContainText(/\d+ files?$/);
  await expect(tree).not.toContainText('POSTGRES_URL');
  // The file already has its first lines, and what the scan is sure of while the agent reads on.
  await expect(page.getByRole('list', { name: 'Resources found' })).toContainText('Postgres database');
  await expect(page.getByText('Claude Code is checking the rest of your app')).toBeVisible();
  await expect(page.locator('.ws-editor .view-lines')).toContainText('projectName: saas-starter');

  // The result is told one resource at a time: the finding across both panes, the line, the block level with it.
  wizard.release('scan');
  const finding = page.locator('.ws-finding');
  await expect(finding).toContainText('Postgres database', { timeout: 15_000 });
  // It says what the line shows, in plain words, and where.
  await expect(finding).toContainText('Postgres driver in package.json:29');
  // Its own price is said apart from the file's estimate, which takes it in when the block is written.
  // It shows for well under a second, between the block's last line and the next step, so the check looks often.
  await expect
    .poll(
      async () =>
        (await finding.locator('.ws-finding-price[data-shown]').count()) === 0
          ? ''
          : await finding.locator('.ws-finding-price[data-shown]').first().textContent(),
      { timeout: 8_000, intervals: [50] }
    )
    .toMatch(/^\$\d+\/mo for this database$/);
  await expect(page.locator('.ws-editor-estimate')).toContainText('Estimate so far');
  // The file it came from is lit in the tree with the line right under it, and says what it became so far.
  const lit = tree.locator('.ws-tree-row[data-focus]');
  await expect(lit).toHaveAttribute('data-path', 'package.json');
  await expect(lit).toContainText('Postgres database');
  await expect(tree.locator('.ws-tree-excerpt-row[data-focus]')).toContainText('"postgres": "^3.4.5"');
  // The cited line and the first line of the block written for it sit at the same height.
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const line = document.querySelector('.ws-tree-excerpt-row[data-focus]')?.getBoundingClientRect().top;
          const block = [...document.querySelectorAll('.ws-editor .view-line')].find((node) =>
            node.textContent?.includes('mainDatabase:')
          );
          return line === undefined || block === undefined ? 999 : Math.abs(block.getBoundingClientRect().top - line);
        }),
      { timeout: 5_000, intervals: [50] }
    )
    .toBeLessThan(3);

  // Then Review, without a skip: the diagram and an editable file.
  await expect(page.getByRole('heading', { name: 'saas-starter on AWS' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /^Skip/ })).toHaveCount(0);

  // Clicking a resource in the picture opens its settings beside it; its key in the file carries the same accent and
  // comes into view.
  await page.locator('[data-iso-kind="node"][data-iso-id="mainDatabase"]').click();
  await expect(page.getByRole('complementary', { name: 'Postgres database settings' })).toBeVisible();
  await expect(page.locator('.stp-diagram__tooltip')).toHaveCount(0);
  await expect(page.locator('.monaco-editor .ws-editor-key')).toHaveCount(1);
  await expect(page.locator('.monaco-editor .view-line', { hasText: 'mainDatabase:' })).toBeInViewport();

  // The reveal plays once: a reload lands on Review.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'saas-starter on AWS' })).toBeVisible();
  await expect(page.locator('.ws-tree-window')).toHaveCount(0);
});

test('on a phone the scan is the tree, and each finding shows its file, its line and the YAML it became', async ({
  page,
  startWizard
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const wizard = await startWizard({ project: 'full-stack-fastapi', scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();

  const tree = page.getByRole('tree', { name: 'Project files' });
  await expect(tree.locator('[data-mark="reading"]')).toHaveAttribute('data-path', '.env');
  await expect(page.getByText('4 found so far')).toBeVisible();

  wizard.release('scan');
  const finding = page.locator('.ws-phone-finding');
  await expect(finding.locator('.ws-phone-finding-head')).toContainText('Postgres database', { timeout: 15_000 });
  await expect(finding).toContainText('Postgres container in compose.yml:4');
  await expect(finding.locator('.ws-tree-row[data-focus]')).toHaveAttribute('data-path', 'compose.yml');
  await expect(finding.locator('.ws-tree-excerpt-row[data-focus]')).toContainText('image: postgres:18');
  await expect(finding.locator('.ws-excerpt[data-kind="yaml"]')).toContainText('mainDatabase:');
  // Nothing is wider than the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  await page.getByRole('button', { name: /^Skip/ }).click();
  await expect(page.getByRole('heading', { name: 'full-stack-fastapi on AWS' })).toBeVisible({ timeout: 15_000 });

  // Review's settings sit under the picture: a row opens a resource's settings at their top, and the way back is there.
  await page
    .getByRole('list', { name: 'Resources' })
    .getByRole('button', { name: /Postgres database/ })
    .click();
  const back = page.getByRole('button', { name: 'All resources' });
  await expect(back).toBeInViewport();
  await back.click();
  await expect(page.getByRole('complementary', { name: 'Overview' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('skipping the reveal at once leaves the generated file exactly as it is, not an edit', async ({
  page,
  startWizard
}) => {
  // The price and other state arrive while the reveal plays; neither they nor a skip may leave anything in the file.
  const wizard = await startWizard({
    project: 'saas-starter',
    projectName: 'a-very-long-project-name-for-the-acme-corporation-billing-service',
    scan: 'held'
  });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  // The scan has written the file's first lines into the editor before anything is found.
  await expect(page.locator('.ws-editor .view-lines')).toContainText('projectName:');
  wizard.release('scan');
  await page.getByRole('button', { name: /^Skip/ }).click({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: / on AWS$/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.ws-editor .view-line').first()).toContainText('projectName:');
  await expect(page.locator('.ws-badge', { hasText: 'Edited' })).toHaveCount(0);
  await expect(page.getByText('Paused while you edit stacktape.yml by hand.')).toHaveCount(0);
});

test('a failed deploy names the fix in this project, keeps the retry, and a stopped CLI says what to do', async ({
  page,
  browser,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', deploy: 'fail', docker: false });
  await page.goto(wizard.url);

  const second = await browser.newPage();
  await second.route('**/*', (route) =>
    route.request().url().startsWith(wizard.origin) ? route.continue() : route.abort()
  );
  await second.goto(wizard.url);
  await expect(second.getByRole('heading', { name: 'This link was already used' })).toBeVisible();
  await second.close();

  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  // Without Docker the site's release command cannot be built here, so it runs after the deploy instead.
  await expect(page.locator('#deploy-migrations')).toContainText(
    'This machine runs npx drizzle-kit migrate right after each deploy'
  );
  await openMigrations(page);
  await expect(page.getByRole('radio', { name: /Before each deploy goes live/ })).toBeDisabled();
  await expect(page.locator('#deploy-migrations')).toContainText(
    "Docker isn't running on this machine. Start Docker to use this option."
  );
  await secretField(page, 'STRIPE_SECRET_KEY').fill('sk_test_123');
  await deployButton(page).click();
  // The failed part leads, then what is left on AWS.
  await expect(page.getByRole('heading', { name: "app didn't start on AWS" })).toBeVisible({ timeout: 15_000 });
  // What happened, why and the fix use this project's names, not a hypothetical database.
  const failure = page.locator('.w-fail');
  await expect(failure).toContainText("couldn't reach a database at localhost:5432");
  await expect(failure).toContainText('mainDatabase');
  await expect(failure).not.toContainText('myDatabase');
  await expect(page.getByText(/AWS is deleting the resources it created\..* Secrets .* may still exist/)).toBeVisible();
  await expect(page.getByRole('heading', { name: /Update your code to read POSTGRES_URL/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deploy again' })).toBeEnabled();
  await page.getByRole('button', { name: 'Full error' }).click();
  await expect(page.locator('pre', { hasText: 'Stack action create failed.' })).toBeVisible();
  // The way back to the file opens it on the lines the fix names.
  await page.getByRole('button', { name: 'Edit stacktape.yml' }).click();
  await expect(page.locator('.ws-editor .view-line', { hasText: 'POSTGRES_URL' })).toBeVisible();
  await page.goBack();

  await wizard.stop();
  await expect(page.getByText('stacktape init stopped').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/Run this in your project folder to deploy again:/)).toBeVisible();
});

test('without AWS credentials, pasted keys become a profile and the check continues; a failed secret says why', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', aws: 'no-credentials', secrets: 'fail' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Connect AWS to deploy' })).toBeVisible();
  await expect(nextStep(page)).toContainText('Next: connect AWS');
  // Secrets are saved in the AWS account, so they wait for it.
  await expect(page.locator('#deploy-secrets')).toContainText('2 secrets to set up after you connect AWS');
  await expect(secretField(page, 'AUTH_SECRET')).toHaveCount(0);
  // The way in is chosen first; no field shows before that.
  await expect(page.getByRole('textbox', { name: 'Access key ID' })).toHaveCount(0);
  const choosePath = (name: RegExp) => choose(page, name);
  await choosePath(/Through my company/);
  await expect(page.getByRole('radio', { name: /Through my company/ })).toBeChecked();
  await expect(page.getByText('aws configure sso --profile default')).toBeVisible();
  // Without an account: a quieter way below the two ways in, ending back on this page.
  await page.getByRole('button', { name: 'No AWS account yet?' }).click();
  await expect(page.getByRole('link', { name: /Create an AWS account/ })).toHaveAttribute(
    'href',
    /portal\.aws\.amazon\.com/
  );
  await expect(page.getByText(/Come back and paste the key under/)).toBeVisible();
  await choosePath(/With an access key/);
  await page.getByRole('textbox', { name: 'Access key ID' }).fill('AKIAIOSFODNN7EXAMPLE');
  await page.getByRole('textbox', { name: 'Secret access key' }).fill('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
  await page.getByRole('button', { name: 'Use this key' }).click();
  await expect(accountControl(page)).toContainText('4815 1623 4200', { timeout: 10_000 });
  await waitForTarget(page);

  await secretField(page, 'STRIPE_SECRET_KEY').fill('x');
  await deployButton(page).click();
  // The deploy saves the secrets first; AWS refused, so nothing was deployed and the rows say why.
  await expect(
    page.getByText("Couldn't save secrets. This AWS profile doesn't have permission.").first()
  ).toBeVisible();
  await expect(deployButton(page)).toBeEnabled();
  await expect(page).toHaveURL(/#deploy$/);
});

test('an expired AWS session names the other profiles of this machine', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', aws: 'rejected' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await expect(page.locator('#deploy-aws')).toContainText('Your AWS session for profile default expired.');
  await page.getByRole('button', { name: 'acme-prod', exact: true }).click();
  await expect(accountControl(page)).toContainText('acme-production', { timeout: 10_000 });
  await waitForTarget(page);
});

test("values the project's .env sets are already in their fields, and the ones for this machine are flagged", async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'full-stack-fastapi' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  // The analysis notes are one folded row; opened, each says what it means for the deploy.
  await page.getByRole('button', { name: /\d+ notes about compose\.yml/ }).click();
  await expect(page.locator('#deploy-notes')).toContainText('backend will run without a health check on AWS');

  // What .env sets is already in its field, marked as coming from there; nothing leaves the page before the deploy.
  await page.getByRole('button', { name: /more already set/ }).click();
  await expect(secretField(page, 'PROJECT_NAME')).toHaveValue('Full Stack FastAPI Project');
  await expect(page.locator('#secret-project_name')).toContainText('.env');
  // A value that points at this machine is flagged until it is changed.
  await expect(page.locator('#secret-domain')).toContainText('This looks like a local development value.');
  await secretField(page, 'DOMAIN').fill('app.acme.io');
  await expect(page.locator('#secret-domain')).not.toContainText('This looks like a local development value.');
});

test('the AWS account is picked by its profile; another profile is checked, and the stack and command follow it', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await accountControl(page).click();
  // Each profile on this machine says how it signs in; the current one also names its account.
  await expect(page.getByRole('option', { name: /acme-dev · 4815 1623 4200 · Access key/ })).toBeVisible();
  await page.getByRole('option', { name: /acme-prod.*SSO sign-in/ }).click();
  await expect(accountControl(page)).toContainText('acme-production', { timeout: 10_000 });
  await expect(accountControl(page)).toContainText('2709 8812 0451');
  await expect(page.locator('#deploy-aws')).toContainText('Signed in as dev@acme.io · AdministratorAccess');
  await waitForTarget(page);
  await expect(page.getByRole('region', { name: 'Deploy summary' })).toContainText('acme-production');
  await page.getByRole('button', { name: 'Deploy from your terminal instead' }).click();
  await expect(page.locator('.w-terminal')).toContainText('--profile acme-prod');
});

test('a stack left behind by a failed first deploy says how to clear it, and can be checked again', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', target: 'blocked' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await expect(page.getByText('A failed first deploy left this stack behind')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/stacktape delete --config stacktape\.yml/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check again' })).toBeEnabled();
  await expect(nextStep(page)).toContainText('fix the blocked stack');
});

test('a stack that is already there is named with what the update changes; deleting data needs a tick', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({
    project: 'saas-starter',
    target: 'updateable',
    deployed: [
      { name: 'app', type: 'nextjs-web' },
      { name: 'oldDatabase', type: 'relational-database' }
    ]
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  const summary = page.getByRole('region', { name: 'Deploy summary' });
  await expect(summary).toContainText('saas-starter-dev is already running. Deploying updates it', { timeout: 10_000 });
  await expect(summary).toContainText('Deletes oldDatabase');
  await expect(summary).toContainText('Adds mainDatabase');
  await expect(summary).toContainText('a few minutes');
  await secretField(page, 'STRIPE_SECRET_KEY').fill('sk_test_123');
  // The one thing left is the tick: the button leads to it, and nothing is deployed.
  await expect(nextStep(page)).toContainText('confirm what will be deleted');
  await page.getByRole('button', { name: 'Update dev' }).click();
  const consent = summary.getByRole('checkbox', { name: 'Delete oldDatabase and its data' });
  await expect(consent).toBeFocused();
  await expect(page).toHaveURL(/#deploy$/);
  await summary.locator('.w-update-consent label').first().click();
  await expect(consent).toBeChecked();
  await page.getByRole('button', { name: 'Update dev' }).click();
  await expect(page.getByRole('heading', { name: 'Your app is updated' })).toBeVisible({ timeout: 15_000 });
});

test('a secret that is in AWS already is kept; only Replace writes over it', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', existingSecrets: ['stripe_secret_key', 'auth_secret'] });
  const saved: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/secret')) saved.push(request.postData() ?? '');
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  // Nothing is missing, so the list is folded to one line.
  await expect(page.locator('#deploy-secrets')).toContainText('2 already in AWS');
  await page.getByRole('button', { name: 'Change secrets' }).click();
  await page.getByRole('button', { name: 'Replace STRIPE_SECRET_KEY' }).click();
  await expect(page.locator('#secret-stripe_secret_key')).toContainText('will get the new value');
  await expect(nextStep(page)).toContainText('enter STRIPE_SECRET_KEY');
  await page.getByRole('button', { name: 'Keep STRIPE_SECRET_KEY unchanged in AWS' }).click();
  // Deployed as it is: no value is sent.
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  expect(saved).toEqual([]);
});

test('a stack that changed after the page looked is not deployed to, and a phone says so at the button', async ({
  page,
  startWizard
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const wizard = await startWizard({
    project: 'saas-starter',
    target: 'appears',
    existingSecrets: ['stripe_secret_key', 'auth_secret']
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await deployButton(page).click();
  await expect(page.locator('.w-bar')).toContainText(
    "Couldn't deploy because a stack with this name now exists in AWS."
  );
  await expect(page).toHaveURL(/#deploy$/);
  await expect(page.getByRole('button', { name: 'Update dev' })).toBeEnabled();
});

test('a deploy the CLI does not answer says so beside the button, and can be pressed again', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', existingSecrets: ['stripe_secret_key', 'auth_secret'] });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await page.route('**/api/deploy', (route) => route.abort(), { times: 1 });
  await deployButton(page).click();
  const summary = page.getByRole('region', { name: 'Deploy summary' });
  await expect(summary).toContainText("Couldn't start the deploy.");
  await expect(summary).not.toContainText('the stack changed');
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
});

test('the stage typed on the Deploy step survives a reload', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await page.getByRole('textbox', { name: 'Stage' }).fill('staging');
  // The CLI remembers the stage it looked up in AWS last.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const state = (await (await fetch('/api/state')).json()) as { deployTarget?: { stage?: string } };
        return state.deployTarget?.stage;
      })
    )
    .toBe('staging');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Deploy to staging' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Stage' })).toHaveValue('staging');
});

test('an empty folder offers app folders below it and starter projects; a failed analysis offers a way on', async ({
  page,
  startWizard
}) => {
  const empty = await startWizard({ project: 'empty', agents: [] });
  await page.goto(empty.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await expect(page.getByRole('heading', { name: 'No app found in this folder' })).toBeVisible({
    timeout: 15_000
  });
  await expect(page.getByText('stacktape init --starterId fullstack-nextjs-drizzle')).toBeVisible();
  // Picking the folder goes on in this page, at Start, for that folder.
  await page.getByRole('button', { name: 'Use services/api' }).click();
  await expect(page.getByRole('button', { name: 'Analyze my project' })).toBeEnabled({
    timeout: 15_000
  });
  await expect(page.getByRole('heading', { name: /saas-starter/ })).toBeVisible();
  expect(new URL(page.url()).origin).toBe(new URL(empty.url).origin);

  const failing = await startWizard({ project: 'saas-starter', scan: 'fail' });
  await page.goto(failing.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  // The reason leads, and the way that works right now is the primary action.
  await expect(page.getByRole('heading', { name: 'Claude Code may have hit a limit' })).toBeVisible({
    timeout: 15_000
  });
  await expect(page.getByText(/Credit balance is too low/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Analyze without AI' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Try Claude Code again' })).toBeEnabled();
  await expect(page.getByText(/exit code/i)).toHaveCount(0);

  // A plan without the model: the page says so, and trying again is with another one.
  const refusing = await startWizard({
    project: 'saas-starter',
    scan: 'fail',
    scanError:
      "There's an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it."
  });
  await page.goto(refusing.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await expect(page.getByRole('heading', { name: "Claude Code couldn't use Opus 5.5" })).toBeVisible({
    timeout: 15_000
  });
  const model = page.locator('.w-model-select');
  await expect(model).toContainText('Sonnet 5.5');
  await model.click();
  await page.getByRole('option', { name: /^Haiku 5\.5/ }).click();
  await page.getByRole('button', { name: 'Try Claude Code again' }).click();
  await expect(page.getByRole('heading', { name: "Claude Code couldn't use Haiku 5.5" })).toBeVisible({
    timeout: 15_000
  });
});

test('signed out, it deploys without an account, then offers the Console and connects from the card', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'full-stack-fastapi', account: 'signed-out' });
  await page.goto(wizard.url);
  await expect(page.getByText(/You don't need a Stacktape account\./)).toBeVisible();
  await analyzeAndReview(page);
  await continueToDeploy(page);
  // An account is offered and nothing more: the deploy goes to the AWS account of this machine's profile.
  await expect(accountBox(page)).toContainText("Without one, your app won't be in the Console");
  // A stage name is required; the button says what is missing instead of doing nothing.
  await waitForTarget(page);
  await page.getByRole('textbox', { name: 'Stage' }).fill('');
  await expect(nextStep(page)).toContainText('enter a stage name');
  await page.getByRole('textbox', { name: 'Stage' }).fill('dev');
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });

  const live = page.getByRole('region', { name: 'Live' });
  // Two addresses, each named for what it is, each with its own Open and Copy.
  await expect(live.getByRole('link', { name: 'Open site' })).toHaveAttribute('href', /cloudfront\.net/);
  await expect(live.getByRole('link', { name: 'Open API' })).toHaveAttribute('href', /cloudfront\.net/);
  await expect(live.getByRole('button', { name: 'Copy API address' })).toBeVisible();
  await expect(live).toContainText('Site');

  // The database is protected on production stages only, so `dev` is removed with one delete.
  const manage = page.getByRole('region', { name: 'Delete this stack' });
  await expect(manage).toContainText('All data in mainDatabase is deleted too, with no backup.');
  await expect(manage).not.toContainText('Deletion protection is on');
  await manage.getByRole('button', { name: 'Delete command', exact: true }).click();
  await expect(manage.getByText(/stacktape delete --config stacktape\.yml/)).toBeVisible();
  await manage.getByRole('button', { name: 'Delete command', exact: true }).click();

  const offer = page.getByRole('region', { name: 'Stacktape Console' });
  await expect(offer).toContainText('free up to $200/month of Stacktape-managed AWS spend');
  const consoleTab = page.waitForEvent('popup');
  await offer.getByRole('button', { name: 'Connect to the Console' }).click();
  const approval = await consoleTab;
  await expect(offer.getByRole('status', { name: 'Sign-in code' })).toHaveText('WDJB-MJHT');
  await approval.getByRole('button', { name: 'Approve' }).click();
  await expect(offer).toContainText('Connected to the Stacktape Console', { timeout: 10_000 });
});

test('signing up on the Deploy step leaves the deploy as it was, and the Console one click away', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await expect(deployButton(page)).toBeEnabled();

  const box = accountBox(page);
  await box.getByLabel('Email').fill('ada@example.com');
  await box.getByLabel('Password').fill('short');
  await box.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(box.getByLabel('Password')).toHaveAccessibleDescription('Use at least 8 characters.');
  await box.getByLabel('Password').fill('password123');
  await box.getByLabel('Password').press('Enter');
  await expect(box.getByLabel('Password')).toHaveAccessibleDescription(/known data breaches/);
  await box.getByLabel('Password').fill('a long enough password');
  await box.getByLabel('Password').press('Enter');

  const code = box.getByLabel('Enter the 6-digit code we sent to ada@example.com');
  await expect(code).toBeFocused();
  // Waiting for the code holds nothing up.
  await expect(deployButton(page)).toBeEnabled();
  // A reload comes back to the same step.
  await page.reload();
  await code.fill('191919');
  await code.press('Enter');
  await expect(code).toHaveAccessibleDescription(/That code is not correct/);
  await code.fill('424242');
  await code.press('Enter');
  await expect(page.getByText("Signed in as ada@example.com in Ada's organization.")).toBeVisible();
  await expect(box).toHaveCount(0);
  await expect(page.locator('#deploy-account')).toContainText('Ready');

  await fillSecrets(page);
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  // As without an account: on AWS addresses, not Stacktape's own.
  await expect(page.getByRole('region', { name: 'Live' })).toContainText('cloudfront.net');
  const offer = page.getByRole('region', { name: 'Stacktape Console' });
  await offer.getByRole('button', { name: 'Connect to the Console' }).click();
  await expect(offer).toContainText('Connected to the Stacktape Console', { timeout: 10_000 });
});

test('an existing account signs in on the Deploy step; one that needs more than a password goes to the Console', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);

  const box = accountBox(page);
  await box.getByRole('button', { name: 'I already have an account' }).click();
  const signIn = async (email: string, password: string) => {
    await box.getByLabel('Email').fill(email);
    await box.getByLabel('Password').fill(password);
    await box.getByRole('button', { name: 'Sign in', exact: true }).click();
  };
  await signIn('dev@acme.io', 'not this one');
  await expect(box.getByRole('alert')).toContainText('Incorrect email or password.');
  await signIn('2fa@acme.io', 'correct horse battery');
  const consoleTab = page.waitForEvent('popup');
  await box.getByRole('button', { name: 'Continue in the Console' }).click();
  await (await consoleTab).close();
  await expect(box.getByRole('status', { name: 'Sign-in code' })).toHaveText('WDJB-MJHT');
  await box.getByRole('button', { name: 'Cancel' }).click();

  const approval = page.waitForEvent('popup');
  await box.getByRole('button', { name: 'Continue with Google' }).click();
  await (await approval).getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(/^Signed in as dev@acme\.io in Acme\.$/)).toBeVisible({ timeout: 10_000 });
});

test('under the Deploy button, the sign-up asks for the email, then the password, and can wait until the app is live', async ({
  page,
  startWizard
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem('stacktape-review-account', 'b'));
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', deploy: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);

  const box = page.getByRole('region', { name: 'Deploy summary' }).locator('.w-account');
  const create = box.getByRole('button', { name: 'Create account', exact: true });
  await box.getByLabel('Email').fill('ada');
  await create.click();
  await expect(box.getByLabel('Email')).toHaveAccessibleDescription('Enter a valid email address.');
  await box.getByLabel('Email').fill('ada@example.com');
  await create.click();
  await expect(box.getByLabel('Choose a password')).toBeFocused();
  await create.click();
  await expect(box.getByLabel('Choose a password')).toHaveAccessibleDescription('Choose a password.');
  await box.getByRole('button', { name: 'Use a different email' }).click();
  await expect(box.getByLabel('Email')).toHaveValue('ada@example.com');
  await create.click();
  await box.getByLabel('Choose a password').fill('a long enough password');
  await create.click();
  await expect(box.getByLabel('Enter the 6-digit code we sent to ada@example.com')).toBeFocused();

  // Deployed before the code came: it can be entered while the app deploys, and once it is live.
  await deployButton(page).click();
  const deploying = page.getByRole('complementary', { name: 'Deploy progress' });
  await expect(deploying.getByLabel('Enter the 6-digit code we sent to ada@example.com')).toBeVisible();
  wizard.release('deploy');
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  const offer = page.getByRole('region', { name: 'Stacktape Console' });
  await expect(offer.getByRole('button', { name: 'Connect to the Console' })).toHaveCount(0);
  await offer.getByLabel('Enter the 6-digit code we sent to ada@example.com').fill('424242');
  await offer.getByRole('button', { name: 'Confirm' }).click();
  await offer.getByRole('button', { name: 'Connect to the Console' }).click();
  await expect(offer).toContainText('Connected to the Stacktape Console', { timeout: 10_000 });
});

test('the sign-up box deploys without an account too, and is there again when the deploy fails', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', deploy: 'fail' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await accountBox(page).getByRole('button', { name: 'Deploy without an account' }).click();
  await expect(accountBox(page)).toContainText("we can't tell this deploy was yours", { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Deploy again' })).toBeEnabled();
});

test('signed in, the Deploy step shows no sign-up box', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-in' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await expect(page.getByRole('region', { name: 'Deploy checklist' })).toBeVisible();
  await expect(accountBox(page)).toHaveCount(0);
  await expect(page.getByText(/^Signed in as/)).toHaveCount(0);
});

test('a Console connection that fails says why, and "Not now" leaves one quiet line', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', connect: 'fail' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });

  const offer = page.getByRole('region', { name: 'Stacktape Console' });
  const consoleTab = page.waitForEvent('popup');
  await offer.getByRole('button', { name: 'Connect to the Console' }).click();
  const approval = await consoleTab;
  await approval.getByRole('button', { name: 'Approve' }).click();
  await expect(offer.getByText("Couldn't connect your AWS account. Your app is unaffected.")).toBeVisible({
    timeout: 10_000
  });
  await expect(offer).toContainText('not authorized to perform: cloudformation:CreateStack');
  await offer.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByText(/Run .*stacktape connect.* later to connect this AWS account/)).toBeVisible();
});
