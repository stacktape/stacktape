import { expect, type Page } from '@playwright/test';
import { test } from './fixtures';

/** Starts the analysis, skips the reveal once it plays, and waits for Review. */
const analyzeAndReview = async (page: Page) => {
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await page.getByRole('button', { name: /^Go to Review/ }).click({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: / on AWS$/ })).toBeVisible({ timeout: 15_000 });
};

/** Review opens on the picture; the file is a tab away. */
const showFile = async (page: Page) => {
  await page.getByRole('tab', { name: 'stacktape.yml' }).click();
  await expect(page.locator('#config-file .monaco-editor .view-line').first()).toBeVisible({ timeout: 15_000 });
};

const showDiagram = (page: Page) => page.getByRole('tab', { name: 'Diagram' }).click();

/** What gets created: a line per resource, which opens in place to its settings. */
/** The month's total, in the bar: it opens to what it is made of. */
const monthlyTotal = (page: Page) => page.locator('.w-bar-opener > button');
const resourceList = (page: Page) => page.getByRole('list', { name: 'Resources' });

const resourceLine = (page: Page, name: string) =>
  resourceList(page)
    .locator('.rv-item')
    .filter({ has: page.locator('.rv-row-name strong', { hasText: name }) });

const lineToggle = (page: Page, name: string) => resourceLine(page, name).locator('.rv-row-toggle');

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

/** The offer of a Stacktape account after a failed deploy. */
const accountBox = (page: Page) => page.locator('.w-account.is-card');

/** The offer of a Stacktape account that the Deploy button opens for a person who is not signed in. */
const accountModal = (page: Page) => page.getByRole('dialog');

/** Answers the modal by deploying without an account: its quiet link under the main button. */
const deployWithoutAccount = (page: Page) =>
  accountModal(page).getByRole('button', { name: 'Deploy without an account', exact: true }).click();

/** The Deploying screen's first step for a signed-in person whose AWS account is not connected. */
const CONNECTING = 'Connecting AWS account 4815 1623 4200 to Stacktape';

/** The summary beside the checklist, or under it on a narrow screen. */
const deploySummary = (page: Page) => page.getByRole('region', { name: 'Deploy summary' }).filter({ visible: true });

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

declare global {
  interface Window {
    /** Whether the AWS account section showed "Checking…" since `watchForChecking`. */
    sawChecking?: boolean;
  }
}

/** Starts noting whether the AWS account section shows "Checking…" at any moment from now on. */
const watchForChecking = (page: Page) =>
  page.evaluate(() => {
    const section = document.getElementById('deploy-aws');
    window.sawChecking = false;
    if (section === null) return;
    new MutationObserver(() => {
      if (/Checking/.test(section.textContent ?? '')) window.sawChecking = true;
    }).observe(section, { subtree: true, childList: true, characterData: true });
  });

const sawChecking = (page: Page) => page.evaluate(() => window.sawChecking === true);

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
  // Beside the picture is the bill: a line per resource with its size and price. The total is in the bar, and opens
  // to where its prices come from.
  await expect(monthlyTotal(page)).toContainText(/About\s*\$\d+\s*\/month on AWS/);
  const cost = page.getByRole('region', { name: 'Estimated monthly cost' });
  await expect(cost).toBeHidden();
  await monthlyTotal(page).click();
  await expect(cost).toContainText('AWS list prices in eu-west-1');
  await expect(cost).toContainText(/1M requests\/month~\$\d+\/mo/);
  await page.keyboard.press('Escape');
  await expect(cost).toBeHidden();
  await expect(monthlyTotal(page)).toBeFocused();
  const database = resourceLine(page, 'Postgres database');
  // What the money buys, and that the database has a public address: the word the picture's mark uses.
  await expect(database).toContainText('t4g.small · 20 GB · public');
  await expect(database).toContainText(/\$\d+\s*\/mo/);
  // Each resource's key line in stacktape.yml ends in a faint note: what it is and what it costs.
  await showFile(page);
  await expect(labels(page).filter({ hasText: 'Postgres database' })).toContainText(/\$\d+\/mo/);
  // A line opens in place to that resource's settings: real AWS sizes, each with its own monthly price, AWS's names
  // beside ours.
  await lineToggle(page, 'Postgres database').click();
  await expect(database).toContainText('Multi-AZ');
  // What the price is made of is one help mark away, not a list on the page.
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
  await showDiagram(page);
  await expect(page.locator('[data-iso-kind="node"][data-iso-id="databaseBastion"]')).toBeVisible();
  await showFile(page);
  // The size picked before going private stays.
  await expect(page.locator('.monaco-editor .view-line', { hasText: 'instanceSize: db.t4g.medium' })).toBeVisible();
  await lineToggle(page, 'Postgres database').click();
  // Secrets and migrations wait for the Deploy step, where they can be resolved.
  await expect(page.getByText('secrets your app reads')).toHaveCount(0);

  // Where it runs is the Deploy step's question, not this one's.
  await expect(page.getByRole('combobox', { name: 'Region' })).toHaveCount(0);

  // The session survives a reload on its cookie; the one-time token is long gone from the address bar.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save and continue' })).toBeVisible();
  await continueToDeploy(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Deploy to dev' })).toBeVisible();
  await waitForTarget(page);
  await page.getByRole('combobox', { name: 'Region' }).click();
  await page.getByRole('option', { name: /us-east-1/ }).click();
  await expect.poll(() => configYaml(page)).toContain('region: us-east-1');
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
  await expect(page.locator('#secret-auth_secret')).toContainText('Generated for you');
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
  // Under the button, only how to undo the deploy: the button itself says when it saves the secrets.
  await expect(page.locator('.w-summary-foot').filter({ visible: true })).toHaveText(
    'You can delete the stack with one command.'
  );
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
  // The head says how far and how long: the step, its real count, and what AWS usually takes for the slowest part.
  await expect(progress.locator('.r-head')).toContainText(/\d+ of \d+ AWS resources/);
  await expect(progress.locator('.r-head')).toContainText('AWS usually needs about 16 min for the database server.');
  await expect(progress.locator('.r-head')).toContainText('Step 4 of 5');
  // The held deploy waits on the database: the AWS resource it waits for is named, and all of them are a click away.
  const databaseRow = progress.locator('.r-row', { hasText: 'Postgres database' });
  await expect(databaseRow).toContainText('Database server · usually about 16 min');
  await databaseRow.getByRole('button', { name: /Postgres database/ }).click();
  await expect(databaseRow.getByRole('list', { name: 'AWS resources for Postgres database' })).toContainText(
    'MainDatabaseDbInstance'
  );
  // The network and roles every part uses are one quiet line of their own.
  await expect(progress.getByRole('button', { name: /Supporting AWS resources/ })).toContainText(/\d+ of \d+/);
  // The log is one tab away: a section per phase, each resource where it happened, and a search that narrows it.
  await progress.getByRole('tab', { name: /^Log/ }).click();
  const log = progress.getByRole('log', { name: 'Deploy log' });
  await expect(log).toContainText('Creating MainDatabaseDbInstance');
  await progress.getByRole('searchbox', { name: 'Search deploy log' }).fill('DbInstance');
  await expect(log.locator('.r-line')).toHaveCount(1);
  wizard.release('deploy');

  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  // What the deploy did stays one click away under the live app.
  await page.getByRole('button', { name: 'View deployment logs' }).click();
  const logs = page.getByRole('dialog', { name: 'Deployment logs' });
  await expect(logs.getByRole('log', { name: 'Deploy log' })).toContainText('Building Nextjs project');
  await logs.getByRole('tab', { name: 'Steps' }).click();
  await logs.getByRole('button', { name: /Creating AWS resources/ }).click();
  await expect(logs.locator('.r-row', { hasText: 'Postgres database' })).toContainText('Ready');
  await page.keyboard.press('Escape');
  await expect(logs).toHaveCount(0);
  // Adding Stacktape to the coding agent says what it gives, then what to ask it.
  const agentRow = page.getByRole('region', { name: 'Add Stacktape to Claude Code' });
  await agentRow.getByRole('button', { name: 'Add to Claude Code' }).click();
  await expect(agentRow).toContainText('Check dev logs for errors from the last hour');
  await expect(page.getByRole('link', { name: 'Open app' })).toHaveAttribute('href', /stacktape-app\.com/);
  // The region picked for this deploy is in the file now, so the next deploy's command needs only the stage.
  await expect(page.locator('.w-lede')).toContainText('us-east-1');
  await page.getByRole('button', { name: 'Show commands' }).click();
  await expect(page.locator('.stp-ui-command-line').first()).toContainText('stacktape deploy --stage dev');
  // The price is for that region too.
  await page.getByRole('button', { name: 'About the estimated cost' }).hover();
  await expect(page.locator('.stp-ui-tooltip')).toContainText('AWS list prices in us-east-1');
  await page.mouse.move(0, 0);
  // Deployed signed in: the stage is already in the Console, so the page links there and offers nothing.
  await expect(page.getByRole('region', { name: 'Stacktape Console' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open in the Console' })).toHaveAttribute(
    'href',
    /\/projects\/saas-starter\/dev\/overview$/
  );
});

test('Review lists resources dearest first, adds its lines up to the total, and a line opened keeps the keyboard', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', deploy: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);

  // As first priced: a setting changed later moves no line.
  const rows = resourceList(page);
  const names = rows.locator('.rv-row-toggle strong');
  await expect(names).toHaveText(['Postgres database', 'Next.js site', '3 secrets']);
  // The estimate is what the rows add up to, the stored secrets among them.
  await expect(rows).toContainText(/\d+ secrets?/);
  await expect(rows.locator('.rv-price').last()).toContainText(/\$\d/);
  const amounts = await rows.locator('.rv-price').allTextContents();
  const sum = amounts.reduce((total, text) => total + Number(/\$(\d+)/.exec(text)?.[1] ?? 0), 0);
  await expect(monthlyTotal(page)).toContainText(new RegExp(`\\$${sum}\\s*/mo`));

  // Opened from the keyboard, a line has its settings under it.
  const database = resourceLine(page, 'Postgres database');
  const toggle = lineToggle(page, 'Postgres database');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // The file says `deletionProtection: production`, and so does the control.
  await expect(database.getByRole('tablist', { name: 'Block deleting' }).locator('[aria-selected="true"]')).toHaveText(
    /Production/
  );
  // A change of price moves no line.
  await database.locator('label.stp-ui-radio', { hasText: 'db.t4g.micro' }).click();
  await expect.poll(() => configYaml(page)).toContain('instanceSize: db.t4g.micro');
  await expect(names).toHaveText(['Postgres database', 'Next.js site', '3 secrets']);
  // Escape closes the line, with the keyboard on it.
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();

  // The list scrolls when it is longer than its panel, and never sideways.
  const list = page.locator('.rv-lines');
  const slack = () =>
    list.evaluate((element) => ({
      across: element.scrollWidth - element.clientWidth,
      down: element.scrollHeight - element.clientHeight
    }));
  await expect.poll(slack).toEqual({ across: 0, down: 0 });
  await toggle.click();
  await expect.poll(async () => (await slack()).down).toBeGreaterThan(0);
  expect((await slack()).across).toBe(0);
});

test('stacktape.yml is editable with schema help, settings write into hand edits, and reset brings the generated file back', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await showFile(page);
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
  await lineToggle(page, 'Postgres database').click();
  const database = resourceLine(page, 'Postgres database');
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
  await showFile(page);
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

  await showFile(page);
  const editor = page.locator('#config-file .monaco-editor').first();
  await editor.locator('.view-line', { hasText: 'instanceSize' }).first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.insertText('instanceSizee: db.t4g.small');
  await expect(editorStatus(page)).toContainText("instanceSizee isn't a valid property here", { timeout: 20_000 });
  await expect(continueButton).toBeDisabled();
  // The picture and the price are those of the last file that worked, and say so.
  await showDiagram(page);
  await expect(page.locator('.rv-diagram[data-outdated]')).toContainText('Showing last valid');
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
  await showFile(page);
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
  // A resource picked on the list is the one the template shows.
  await group.click();
  await page.getByRole('option', { name: /Whole template/ }).click();
  await expect(group).toContainText('All');
  await lineToggle(page, 'Postgres database').click();
  await expect(group).toContainText('mainDatabase');

  // TypeScript, checked against the stacktape package's own types.
  await page.getByRole('tab', { name: 'stacktape.yml' }).click();
  await page.getByRole('tab', { name: /^(TypeScript|TS)$/ }).click();
  const editor = page.locator('#config-file .monaco-editor').first();
  await expect(editor.locator('.view-lines')).toContainText('defineConfig', { timeout: 20_000 });
  await expect(page.getByRole('tab', { name: 'stacktape.ts' })).toBeVisible();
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
  const size = editor.locator('.view-line', { hasText: 'instanceSize' }).first();
  // The first click can land while the picked resource's block is still scrolling into view.
  await size.click();
  await page.waitForTimeout(300);
  await size.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.type("instanceSize: 'db.t4g.micro',");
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
  await expect(analyzer).toContainText('Recommended');
  await expect(page.locator('.w-model-select')).toContainText('Opus 5.5');
  await pickAnalyzer(/^Codex/);
  await expect(page.locator('.w-model-select')).toContainText('GPT-6.2 Sol');
  await expect(page.getByText('Codex fills any gaps.')).toBeVisible();
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await expect(page.getByRole('heading', { name: / on AWS$|^Writing/ })).toBeVisible({ timeout: 15_000 });
  const choice = await page.evaluate(
    async () => ((await (await fetch('/api/state')).json()) as { choice?: { agentId: string; modelId: string } }).choice
  );
  expect(choice).toEqual({ agentId: 'codex', modelId: 'gpt-6.2-sol' });
});

test('the analysis fills Review over the project tree while it reads, then adds what it found without a jump, once', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();

  // While the agent reads: who reads and for how long, and the project's own tree with the file being read lit.
  const panel = page.getByRole('region', { name: 'Analysis' });
  await expect(panel).toContainText('Claude Code is reading your code');
  await expect(panel).toContainText(/\d:\d\d/);
  await expect(page.locator('.ws-head')).toContainText('This usually takes about 1 min.');
  const tree = page.getByRole('tree', { name: 'Project files' });
  const reading = tree.locator('.ws-tree-row[data-reading]');
  await expect(reading).toHaveCount(1);
  await expect(reading).toHaveAttribute('data-path', '.env.example');
  // Of an environment file the agent gets the names, never the values: the row says so only when pointed at.
  await expect(reading).toHaveText('.env.example');
  await expect(reading).toHaveAttribute('title', '.env.example\nreading names only, no values');
  await expect(page.locator('main')).not.toContainText('POSTGRES_URL');
  // The tree says nothing else: no counts, notes or marks of what was read.
  await expect(tree.locator('[data-kind="more"]').first()).toHaveText(/^\+\d+ (more|folders?)/);
  await expect(tree).not.toContainText(/reading|\bread\b|→/);
  // What the scan is sure of is on the bill and in the picture, where Review will have it; there is no file yet.
  const line = resourceLine(page, 'Postgres database');
  const node = page.locator('[data-iso-kind="node"][data-iso-id="mainDatabase"]');
  await expect(line).toContainText(/\$\d+\s*\/mo/);
  await expect(node).toBeVisible();
  await expect(lineToggle(page, 'Postgres database')).toBeDisabled();
  await expect(page.getByRole('tab')).toHaveText(['Diagram']);
  await expect(page.getByRole('button', { name: 'Save and continue' })).toHaveCount(0);
  const places = async () => ({
    line: await line.locator('.rv-row').boundingBox(),
    node: await node.locator('[data-iso-kind="config-name"]').boundingBox(),
    panel: await page.locator('#config-file').boundingBox()
  });
  const during = await places();

  // The tree stays while the analysis adds what it found, standing still: no scanner line, no row lit.
  wizard.release('scan');
  const reveal = await page.waitForFunction(
    () => {
      const workspace = document.querySelector('.ws[data-phase="reveal"]');
      return workspace === null
        ? undefined
        : {
            tree: workspace.querySelector('.ws-tree-row[data-path]') !== null,
            beam: workspace.querySelector('.ws-tree-beam') !== null,
            lit: workspace.querySelector('.ws-tree-row[data-reading]') !== null
          };
    },
    undefined,
    { polling: 'raf', timeout: 15_000 }
  );
  expect(await reveal.jsonValue()).toEqual({ tree: true, beam: false, lit: false });
  // Then Review, without a skip.
  await expect(page.getByRole('heading', { name: 'saas-starter on AWS' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /^Go to Review/ })).toHaveCount(0);
  await expect(page.locator('.ws-tree-window')).toHaveCount(0);
  // What the analysis put on the page is where it was.
  expect(await places()).toEqual(during);
  await expect(page.getByRole('tab')).toHaveText(['Diagram', 'stacktape.yml', 'CloudFormation']);

  // Clicking a resource in the picture opens its line; its key in the file carries the same accent.
  await node.click();
  await expect(lineToggle(page, 'Postgres database')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.stp-diagram__tooltip')).toHaveCount(0);
  await showFile(page);
  await expect(page.locator('.monaco-editor .ws-editor-key')).toHaveCount(1);
  await expect(page.locator('.monaco-editor .view-line', { hasText: 'mainDatabase:' })).toBeInViewport();

  // The reveal plays once: a reload lands on Review.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'saas-starter on AWS' })).toBeVisible();
  await expect(page.locator('.ws-tree-window')).toHaveCount(0);
});

test('on a phone the scan is the tree with its line, the picture and the bill, and nothing is wider than the phone', async ({
  page,
  startWizard
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const wizard = await startWizard({ project: 'full-stack-fastapi', scan: 'held' });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();

  await expect(page.getByText('4 found')).toBeVisible();
  const tree = page.getByRole('tree', { name: 'Project files' });
  // The file being read is folded into the last row on a phone's short tree: that row is lit, and only that one.
  await expect(tree.locator('.ws-tree-row[data-reading]')).toHaveCount(1);
  await expect(tree.locator('.ws-tree-row[data-reading]')).toHaveAttribute('data-kind', 'more');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  wizard.release('scan');
  await expect(page.getByRole('heading', { name: 'full-stack-fastapi on AWS' })).toBeVisible({ timeout: 15_000 });

  // Review's lines sit under the picture: one opens in place, and closes from its own head.
  const toggle = lineToggle(page, 'Postgres database');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toBeInViewport();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('skipping the reveal at once leaves the generated file exactly as it is, not an edit', async ({
  page,
  startWizard
}) => {
  // The price and other state arrive while the reveal plays; neither they nor a skip may count as an edit of the file.
  const wizard = await startWizard({
    project: 'saas-starter',
    projectName: 'a-very-long-project-name-for-the-acme-corporation-billing-service',
    scan: 'held'
  });
  await page.goto(wizard.url);
  await page.getByRole('button', { name: 'Analyze my project' }).click();
  await expect(page.locator('.ws-tree-row').first()).toBeVisible();
  wizard.release('scan');
  await page.getByRole('button', { name: /^Go to Review/ }).click({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: / on AWS$/ })).toBeVisible({ timeout: 15_000 });
  await showFile(page);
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
    "Docker isn't running on this computer. Start Docker to use this option."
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
  // This fixture's AWS undoes the attempt at once, so the sentence may already have reached its end.
  await expect(
    page.getByText(/AWS (is deleting|deleted) the resources it created\..* Secrets .* may still exist/)
  ).toBeVisible();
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

test('the failed screen follows AWS while it undoes the deploy, and the retry waits for it', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', deploy: 'fail', rollback: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  // AWS refuses a deploy while it deletes the failed one, so the retry is off and says why.
  const undo = page.locator('.r-failed-undo');
  await expect(undo).toHaveAttribute('data-rollback', 'running', { timeout: 15_000 });
  await expect(undo).toContainText('AWS is deleting the resources it created.');
  const again = page.getByRole('button', { name: 'Deploy again' });
  await expect(again).toBeDisabled();
  await page.locator('.r-failed-again').hover();
  await expect(page.locator('.stp-ui-tooltip')).toContainText('AWS is still undoing the failed deploy');
  await page.mouse.move(0, 0);
  wizard.release('rollback');
  // The same sentence finishes, and the retry comes back.
  await expect(undo).toHaveAttribute('data-rollback', 'done', { timeout: 10_000 });
  await expect(undo).toContainText('AWS deleted the resources it created.');
  await expect(again).toBeEnabled();
  await expect(page.getByRole('link', { name: 'Open stack in AWS console' })).toHaveCount(0);
});

test('a failed update shows AWS putting the previous version back until it is back', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', target: 'updateable', deploy: 'fail', rollback: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  const undo = page.locator('.r-failed-undo');
  await expect(undo).toHaveAttribute('data-rollback', 'running', { timeout: 15_000 });
  await expect(undo).toContainText(/AWS is restoring \S+ to the previous version\. Your app is still running\./);
  await expect(page.getByRole('button', { name: 'Deploy again' })).toBeDisabled();
  wizard.release('rollback');
  await expect(undo).toHaveAttribute('data-rollback', 'done', { timeout: 10_000 });
  await expect(undo).toContainText(/AWS restored \S+ to the previous version\. Your app is still running\./);
  await expect(page.getByRole('button', { name: 'Deploy again' })).toBeEnabled();
});

test('when AWS cannot delete a failed deploy, the screen says so and links the stack', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', deploy: 'fail', rollback: 'fails' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  const undo = page.locator('.r-failed-undo');
  await expect(undo).toHaveAttribute('data-rollback', 'failed', { timeout: 20_000 });
  await expect(undo).toContainText("AWS couldn't delete everything it created.");
  await expect(page.getByRole('link', { name: 'Open stack in AWS console' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deploy again' })).toBeEnabled();
});

test('without AWS credentials, pasted keys become a profile and the check continues; a failed secret says why', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', aws: 'no-credentials', secrets: 'fail' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to AWS to deploy' })).toBeVisible();
  await expect(nextStep(page)).toContainText('Next: sign in to AWS');
  await expect(page.locator('#deploy-aws')).toContainText(
    "Use an account with permission to create resources (AdministratorAccess on a personal account). Your credentials stay on this computer and aren't sent to Stacktape."
  );
  // Secrets are saved in the AWS account, so they wait for it.
  await expect(page.locator('#deploy-secrets')).toContainText('2 secrets to set up after you sign in to AWS');
  await expect(secretField(page, 'AUTH_SECRET')).toHaveCount(0);
  // Three ways in, in this order, and none chosen: no field shows before that.
  await expect(page.locator('#deploy-aws label.stp-ui-radio')).toHaveText([
    /^Sign in with your browser/,
    /^Through my company/,
    /^With an access key/
  ]);
  await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Access key ID' })).toHaveCount(0);
  const choosePath = (name: RegExp) => choose(page, name);
  await choosePath(/Through my company/);
  await expect(page.getByRole('radio', { name: /Through my company/ })).toBeChecked();
  // The company sign-in happens on this page: no terminal command, and no AWS CLI.
  await expect(page.getByRole('textbox', { name: 'SSO start URL' })).toBeVisible();
  await expect(
    page.getByText("Your company's AWS IAM Identity Center start URL. You only enter this once.")
  ).toBeVisible();
  await expect(page.getByText(/\baws (configure|sso|login|iam)\b|AWS CLI/)).toHaveCount(0);
  // Without an account: a quieter way below the three ways in, ending back on this page at the browser sign-in.
  await page.getByRole('button', { name: 'No AWS account yet?' }).click();
  await expect(page.getByRole('link', { name: /Create an AWS account/ })).toHaveAttribute(
    'href',
    /portal\.aws\.amazon\.com/
  );
  await expect(page.locator('#aws-new li')).toHaveCount(2);
  await page.locator('#aws-new').getByRole('button', { name: 'Sign in with your browser' }).click();
  await expect(page.getByRole('radio', { name: /Sign in with your browser/ })).toBeChecked();
  await expect(
    page.getByText("Opens AWS's sign-in page. Temporary credentials renew for up to 12 hours.")
  ).toBeVisible();
  await choosePath(/With an access key/);
  await expect(page.locator('#deploy-aws')).toContainText(
    "Saved in ~/.aws as profile default. Your key stays on this computer and isn't sent to Stacktape."
  );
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

test('without AWS credentials, a company sign-in on the page becomes the profile the deploy uses', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', aws: 'no-credentials', awsSso: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await choose(page, /Through my company/);
  const startUrl = page.getByRole('textbox', { name: 'SSO start URL' });
  // A start URL the page can tell is wrong is refused under its field, before anything is sent.
  await startUrl.fill('acme');
  await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  await expect(page.getByText('Enter the whole address, like https://acme.awsapps.com/start.')).toBeVisible();
  await startUrl.fill('acme.awsapps.com');
  await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  // The sign-in waits in another tab, with the code to compare; nothing was saved yet.
  await expect(page.getByText('WDJB-MJHT')).toBeVisible();
  await expect(page.locator('#deploy-aws')).toContainText('Finish signing in on the sign-in page and confirm code');
  await expect(page.getByRole('link', { name: /sign-in page/ })).toHaveAttribute('href', /device\.sso\./);
  wizard.release('aws-sso');
  // Three accounts: none is preselected; one role is.
  const account = page.getByRole('combobox', { name: 'AWS account' });
  await expect(account).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Use this account' })).toBeDisabled();
  await page.getByText('Choose an account', { exact: true }).click();
  await page.getByRole('option', { name: /Acme production/ }).click();
  await expect(page.locator('.w-path-body')).toContainText('AdministratorAccess');
  await expect(page.getByText('Choose a role with permission to create resources.')).toBeVisible();
  await page.getByRole('button', { name: 'Use this account' }).click();
  await expect(accountControl(page)).toContainText('4815 1623 4200', { timeout: 10_000 });
});

test('without AWS credentials, signing in with the browser saves a profile on this computer and the check continues', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', aws: 'no-credentials', awsBrowser: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await choose(page, /Sign in with your browser/);
  await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  // The CLI opens AWS's page; this one waits, with a way back to it and a way to stop.
  const reopen = page.getByRole('link', { name: /Open sign-in page again/ });
  await expect(reopen).toHaveAttribute('href', /signin\.aws\.amazon\.com\/v1\/authorize/);
  await expect(page.locator('#deploy-aws')).toContainText('Finish signing in on AWS.');
  // The other cards stay as they were, and nothing jumps: the waiting line sits where the button was.
  await expect(page.getByRole('radio', { name: /Sign in with your browser/ })).toBeChecked();
  wizard.release('aws-browser');
  await expect(accountControl(page)).toContainText('4815 1623 4200', { timeout: 10_000 });
  await waitForTarget(page);
});

test('a browser sign-in can be cancelled, and one that AWS denied, timed out or refused says what to do', async ({
  page,
  startWizard
}) => {
  const held = await startWizard({ project: 'saas-starter', aws: 'no-credentials', awsBrowser: 'held' });
  await page.goto(held.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await choose(page, /Sign in with your browser/);
  await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  await expect(page.getByRole('link', { name: /Open sign-in page again/ })).toBeVisible();
  await page.locator('#deploy-aws').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Sign in to AWS', exact: true })).toBeVisible();
  await expect(page.locator('#deploy-aws').getByRole('alert')).toHaveCount(0);
  await held.stop();

  // One CLI at a time, each with its own answer from AWS.
  for (const [awsBrowser, text] of [
    ['denied', 'AWS sign-in was denied or canceled. Sign in again to continue.'],
    ['timeout', 'AWS sign-in timed out before you finished. Sign in again to get a new link.'],
    [
      'permission',
      "This IAM user doesn't have permission for browser sign-in (AdministratorAccess includes it). Ask your AWS admin to grant it, or choose another sign-in method below."
    ]
  ] as const) {
    const wizard = await startWizard({ project: 'saas-starter', aws: 'no-credentials', awsBrowser });
    await page.goto(wizard.url);
    await analyzeAndReview(page);
    await continueToDeploy(page);
    await choose(page, /Sign in with your browser/);
    await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: text })).toBeVisible({ timeout: 10_000 });
    // Signing in again is the same button, right under it.
    await expect(page.getByRole('button', { name: 'Sign in to AWS', exact: true })).toBeEnabled();
    await wizard.stop();
  }
});

test('with the browser on another computer, the code AWS shows is pasted on the page', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', aws: 'no-credentials', awsBrowser: 'cross-device' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await choose(page, /Sign in with your browser/);
  await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  await expect(page.getByRole('link', { name: /sign-in page/ })).toHaveAttribute('href', /signin\.aws\.amazon\.com/);
  const code = page.getByRole('textbox', { name: 'Paste the code the AWS page shows' });
  // Half a code is caught on the page; a whole code AWS did not show is refused by the CLI.
  await code.fill('abc');
  await page.getByRole('button', { name: 'Use this code' }).click();
  await expect(page.getByText("That isn't the code AWS showed. Copy all of it.")).toBeVisible();
  await code.fill('Tk9UVEhFQ09ERQ==');
  await page.getByRole('button', { name: 'Use this code' }).click();
  await expect(page.getByText("That isn't the code AWS showed. Copy all of it.")).toBeVisible();
  await code.fill('QUJDREVGR0g=');
  await page.getByRole('button', { name: 'Use this code' }).click();
  await expect(accountControl(page)).toContainText('4815 1623 4200', { timeout: 10_000 });
});

test('an expired browser sign-in is one button that opens AWS sign-in page again', async ({ page, startWizard }) => {
  const wizard = await startWizard({
    project: 'saas-starter',
    aws: 'rejected',
    profileKind: 'login',
    awsSignIn: 'held',
    singleProfile: true
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await expect(page.locator('#deploy-aws')).toContainText('Your AWS session for profile default expired.');
  await expect(
    page.getByText("Opens AWS's sign-in page. Temporary credentials renew for up to 12 hours.")
  ).toBeVisible();
  // One button: the three ways stay folded away.
  await expect(page.getByRole('radio')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  await expect(page.getByRole('link', { name: /Open sign-in page again/ })).toHaveAttribute(
    'href',
    /signin\.aws\.amazon\.com/
  );
  wizard.release('aws-sign-in');
  // One profile on this machine: the account is named without a picker.
  await expect(page.locator('#deploy-aws')).toContainText('4815 1623 4200', { timeout: 10_000 });
});

test('an expired company session is one button, and the other ways wait behind "Use another AWS account"', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({
    project: 'saas-starter',
    aws: 'rejected',
    profileKind: 'sso',
    singleProfile: true
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await expect(page.locator('#deploy-aws')).toContainText('Your AWS session for profile default expired.');
  await expect(page.getByText("Opens your company's sign-in page.")).toBeVisible();
  await expect(page.getByText(/\baws (configure|sso|login)\b|AWS CLI/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Use another AWS account' }).click();
  await expect(page.getByRole('radio')).toHaveCount(3);
});

test('AWS refusing a key or access says what to ask for, and the other ways to sign in are one click away', async ({
  page,
  startWizard
}) => {
  const denied = await startWizard({ project: 'saas-starter', aws: 'denied', singleProfile: true });
  await page.goto(denied.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await expect(page.locator('#deploy-aws')).toContainText(
    'AWS denied access for profile default. Ask whoever manages this AWS account for permission to create resources, or sign in with another account.'
  );
  await page.getByRole('button', { name: 'Use another AWS account' }).click();
  await expect(page.getByRole('radio')).toHaveCount(3);
  await denied.stop();

  const invalid = await startWizard({ project: 'saas-starter', aws: 'invalid', singleProfile: true });
  await page.goto(invalid.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  // The key form leads; the two other ways are behind the link.
  await expect(page.getByRole('textbox', { name: 'Access key ID' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in another way' }).click();
  await expect(page.getByRole('radio')).toHaveCount(2);
  await expect(page.getByRole('radio', { name: /Sign in with your browser/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Through my company/ })).toBeVisible();
});

test('"Use another account" on a working AWS row offers the three ways in, and a browser sign-in becomes the profile', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await page.getByRole('button', { name: 'Use another account' }).click();
  const another = page.locator('#deploy-another-account');
  await expect(another.getByRole('group', { name: 'Sign in to another AWS account' })).toBeVisible();
  await expect(another.getByRole('radio')).toHaveCount(3);
  await expect(another).toContainText("Credentials stay on this computer and aren't sent to Stacktape.");
  await expect(page.getByRole('button', { name: 'Refresh profiles' })).toHaveCount(0);
  await expect(another.getByText(/\baws (configure|sso|login)\b|AWS CLI/)).toHaveCount(0);
  await choose(page, /Sign in with your browser/);
  await another.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  await expect(accountControl(page)).toContainText('alice', { timeout: 10_000 });
  await expect(page.locator('#deploy-aws')).toContainText('Signed in as IAM user alice');
  await expect(another.getByRole('radio')).toHaveCount(0);
});

test('signed in with a connected account and no AWS sign-in here, the deploy goes through Stacktape', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({
    project: 'saas-starter',
    aws: 'no-credentials',
    account: 'signed-in',
    connectedAccounts: ['acme-production']
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  const aws = page.locator('#deploy-aws');
  await expect(aws).toContainText('acme-production', { timeout: 10_000 });
  await expect(aws).toContainText('Connected to Acme in Stacktape · Use another account');
  // Nothing to sign in to: the three ways wait behind "Use another account".
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to AWS to deploy' })).toHaveCount(0);
  await expect(aws.getByRole('radio')).toHaveCount(0);
  await page.getByRole('button', { name: 'About the AWS account' }).hover();
  await expect(
    page.getByText(
      'This AWS account is connected to Stacktape (Acme), so the CLI gets short-lived credentials through Stacktape without a local AWS sign-in.'
    )
  ).toBeVisible();
  await waitForTarget(page);
  // The command names the connected account, and no profile of this machine.
  await page.getByRole('button', { name: 'Deploy from your terminal instead' }).click();
  await expect(page.locator('.w-terminal')).toContainText('--aws-account acme-production');
  await expect(page.locator('.w-terminal')).not.toContainText('--profile');
  await fillSecrets(page);
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
});

test('with several connected accounts and no AWS sign-in here, the account list waits for a pick, with the ways to sign in under it', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({
    project: 'saas-starter',
    aws: 'no-credentials',
    account: 'signed-in',
    connectedAccounts: ['acme-production', 'acme-staging']
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  const aws = page.locator('#deploy-aws');
  // Nothing is picked for the person: the list waits, and the three ways to sign in are one click away.
  await expect(aws.getByText('Choose an account', { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(aws.getByRole('radio')).toHaveCount(0);
  await aws.getByRole('button', { name: 'Use another account' }).click();
  await expect(aws.getByRole('radio')).toHaveCount(3);
  await aws.getByText('Choose an account', { exact: true }).click();
  await expect(page.getByRole('option', { name: /acme-production/ })).toBeVisible();
  await page.getByRole('option', { name: /acme-staging/ }).click();
  await expect(accountControl(page)).toContainText('acme-staging', { timeout: 10_000 });
  await expect(aws.getByRole('radio')).toHaveCount(0);
  await waitForTarget(page);
  await page.getByRole('button', { name: 'Deploy from your terminal instead' }).click();
  await expect(page.locator('.w-terminal')).toContainText('--aws-account acme-staging');
  // Another account is one pick away, and so is signing in here instead.
  await accountControl(page).click();
  await page.getByRole('option', { name: /acme-production/ }).click();
  await expect(accountControl(page)).toContainText('acme-production', { timeout: 10_000 });
  await page.getByRole('button', { name: 'Use another account' }).click();
  await expect(page.locator('#deploy-another-account').getByRole('radio')).toHaveCount(3);
});

test('a profile of this machine is in the list beside the connected accounts, and takes over when picked', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({
    project: 'saas-starter',
    account: 'signed-in',
    connectedAccounts: ['acme-production', 'acme-staging']
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  const aws = page.locator('#deploy-aws');
  await expect(aws.getByText('Choose an account', { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(nextStep(page)).toContainText('choose an AWS account');
  await accountControl(page).click();
  await expect(page.getByRole('option', { name: /acme-staging/ })).toContainText('Connected to Stacktape');
  await page.getByRole('option', { name: /^default/ }).click();
  await expect(aws).toContainText('Signed in as IAM user dev', { timeout: 10_000 });
  await waitForTarget(page);
  await page.getByRole('button', { name: 'Deploy from your terminal instead' }).click();
  await expect(page.locator('.w-terminal')).toContainText('--profile default');
  await expect(page.locator('.w-terminal')).not.toContainText('--aws-account');
});

test('a start URL AWS refuses is named under its field', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', aws: 'no-credentials', awsSso: 'bad-start-url' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await choose(page, /Through my company/);
  await page.getByRole('textbox', { name: 'SSO start URL' }).fill('https://acme.awsapps.com/start');
  await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
  await expect(page.getByText(/AWS refused the sign-in\. Check the start URL/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'SSO start URL' })).toHaveValue('https://acme.awsapps.com/start');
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

test('signed in with one connected AWS account, the wizard deploys there without AWS credentials on this computer', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({
    project: 'go-clean-template',
    aws: 'no-credentials',
    connectedAccounts: ['production']
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await expect(page.locator('#deploy-aws')).toContainText('6042 1883 7745');
  await expect(page.locator('#deploy-aws')).toContainText('Connected to Acme in Stacktape');
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('main')).toContainText('6042 1883 7745');
});

test('with several connected AWS accounts, nothing deploys until one is chosen', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'go-clean-template', connectedAccounts: ['production', 'staging'] });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await page.getByRole('button', { name: 'choose an AWS account' }).first().click();
  await page.getByRole('combobox', { name: 'AWS account' }).press('ArrowDown');
  await page.getByRole('option', { name: /staging/ }).click();
  await expect(page.locator('#deploy-aws')).toContainText('9381 7265 0413');
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('main')).toContainText('9381 7265 0413');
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

test('a check that fails after the click says so, not that the stack changed', async ({ page, startWizard }) => {
  const wizard = await startWizard({
    project: 'saas-starter',
    target: 'fails-later',
    existingSecrets: ['stripe_secret_key', 'auth_secret']
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await deployButton(page).click();
  await expect(page.locator('body')).toContainText("Couldn't check if this stack already exists in AWS.");
  await expect(page.locator('body')).not.toContainText('the stack changed');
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
  await expect(page.getByText(/You can deploy with or without a Stacktape account\./)).toBeVisible();
  await analyzeAndReview(page);
  await continueToDeploy(page);
  // The page itself asks nothing about an account.
  await expect(page.getByRole('region', { name: 'Deploy checklist' })).not.toContainText('Stacktape account');
  // A stage name is required; the button says what is missing instead of doing nothing.
  await waitForTarget(page);
  await page.getByRole('textbox', { name: 'Stage' }).fill('');
  await expect(nextStep(page)).toContainText('enter a stage name');
  await page.getByRole('textbox', { name: 'Stage' }).fill('dev');
  await waitForTarget(page);
  await fillSecrets(page);
  // The click that would deploy offers an optional account, with the form open and the cursor in it; deploying without
  // one is a quiet link under the main button, explained behind its help mark.
  await deployButton(page).click();
  const choice = accountModal(page);
  await expect(choice.getByRole('heading', { name: 'Create an optional Stacktape account' })).toBeVisible();
  await expect(choice.getByLabel('Email', { exact: true })).toBeFocused();
  await expect(choice.getByRole('button', { name: 'Create account and deploy to dev' })).toBeEnabled();
  await choice.getByRole('button', { name: 'About deploying without an account' }).hover();
  await expect(page.locator('.stp-ui-tooltip')).toContainText('Stacktape gets no AWS access');
  await page.mouse.move(0, 0);
  // Without an account the deploy goes to the AWS account of this machine's profile.
  await deployWithoutAccount(page);
  await expect(choice.getByLabel('Email', { exact: true })).toHaveCount(0);
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });

  const live = page.getByRole('region', { name: 'Live' });
  // Two addresses, each named for what it is, each with its own Open and Copy.
  await expect(live.getByRole('link', { name: 'Open site' })).toHaveAttribute('href', /cloudfront\.net/);
  await expect(live.getByRole('link', { name: 'Open API' })).toHaveAttribute('href', /cloudfront\.net/);
  await expect(live.getByRole('button', { name: 'Copy API address' })).toBeVisible();
  await expect(live).toContainText('Site');

  // The database is protected on production stages only, so `dev` is removed with one delete.
  const commands = page.getByRole('region', { name: 'Terminal commands' });
  await expect(commands.getByText(/stacktape delete/)).toBeHidden();
  await commands.getByRole('button', { name: 'Show commands' }).click();
  await expect(commands).toContainText('All data in mainDatabase is deleted too, with no backup.');
  await expect(commands).not.toContainText('Deletion protection is on');
  await expect(commands.getByText(/stacktape delete --config stacktape\.yml/)).toBeVisible();
  // The one place on the page with the command and what it deletes.
  await expect(page.getByText(/stacktape delete --config/)).toHaveCount(1);
  await expect(page.getByText(/All data in/)).toHaveCount(1);

  const consoleOffer = page.getByRole('region', { name: 'Stacktape Console' });
  await consoleOffer.getByRole('button', { name: 'About the Stacktape Console' }).hover();
  await expect(page.locator('.stp-ui-tooltip')).toContainText('free up to $200/month of managed AWS spend');
  await page.mouse.move(0, 0);
  const consoleTab = page.waitForEvent('popup');
  await consoleOffer.getByRole('button', { name: 'Connect to the Console' }).click();
  const signIn = await consoleTab;
  await expect(consoleOffer.getByRole('status')).toContainText('Waiting for the Console');
  await signIn.getByRole('button', { name: 'Signed in, one organization' }).click();
  await expect(consoleOffer).toContainText('Connected to the Stacktape Console', { timeout: 10_000 });
});

test('signing up from the Deploy button connects the AWS account and deploys once the code is confirmed', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', connect: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await expect(deployButton(page)).toBeEnabled();

  await deployButton(page).click();
  const box = accountModal(page);
  await box.getByRole('button', { name: 'Create account and deploy to dev' }).click();
  await expect(box.getByLabel('Email', { exact: true })).toHaveAccessibleDescription('Enter your email address.');
  await expect(box.getByLabel('Password')).toHaveAccessibleDescription('Choose a password.');
  await box.getByLabel('Email', { exact: true }).fill('ada@example.com');
  await box.getByLabel('Password').fill('short');
  await box.getByRole('button', { name: 'Create account and deploy to dev' }).click();
  await expect(box.getByLabel('Password')).toHaveAccessibleDescription('Use at least 12 characters.');
  await box.getByLabel('Password').fill('password1234');
  await box.getByLabel('Password').press('Enter');
  await expect(box.getByLabel('Password')).toHaveAccessibleDescription(/known data breaches/);
  await box.getByLabel('Password').fill('a long enough password');
  await box.getByLabel('Password').press('Enter');

  await expect(box.getByRole('heading', { name: 'Confirm your email' })).toBeVisible();
  await expect(box).toContainText('We sent a 6-digit code to ada@example.com.');
  const code = box.getByLabel('6-digit code');
  await expect(code).toBeFocused();
  // A reload closes the modal; the Deploy button opens it again at the same step.
  await page.reload();
  await expect(box).toHaveCount(0);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await code.fill('191919');
  await code.press('Enter');
  await expect(code).toHaveAccessibleDescription(/That code isn't correct/);
  // Confirming the code deploys: nobody presses Deploy a second time. The deploy connects the AWS account first.
  await code.fill('424242');
  await code.press('Enter');
  const progress = page.getByRole('complementary', { name: 'Deploy progress' });
  await expect(progress.locator('.r-head-label')).toHaveText(CONNECTING, { timeout: 15_000 });
  wizard.release('connect');
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  // Through the Console: it links there, and offers nothing more.
  await expect(page.getByRole('link', { name: 'Open in the Console' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect to the Console' })).toHaveCount(0);
});

test('who signs up from the Deploy button and chooses not to connect the AWS account gets a deploy that does not', async ({
  page,
  startWizard
}) => {
  // `held`: a deploy that connects would wait for ever.
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', connect: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  const box = accountModal(page);
  await expect(box).toContainText('Also connects your AWS account');
  await box.getByRole('button', { name: "Don't connect" }).click();
  await expect(box).toContainText("Won't connect your AWS account");
  await box.getByLabel('Email', { exact: true }).fill('ada@example.com');
  await box.getByLabel('Password').fill('a long enough password');
  await box.getByLabel('Password').press('Enter');
  await box.getByLabel('6-digit code').fill('424242');
  await box.getByLabel('6-digit code').press('Enter');
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('link', { name: 'Open in the Console' })).toHaveCount(0);
});

test('an existing account signs in from the Deploy button and deploys; one that needs more than a password goes to the Console', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);

  await deployButton(page).click();
  const box = accountModal(page);
  await box.getByRole('button', { name: 'I already have an account' }).click();
  await expect(box.getByRole('heading', { name: 'Sign in to Stacktape' })).toBeVisible();
  await expect(box).not.toContainText('By creating an account');
  const signIn = async (email: string, password: string) => {
    await box.getByLabel('Email', { exact: true }).fill(email);
    await box.getByLabel('Password').fill(password);
    await box.getByRole('button', { name: 'Sign in and deploy to dev' }).click();
  };
  await signIn('dev@acme.io', 'not this one');
  await expect(box.getByRole('alert')).toContainText('Incorrect email or password.');
  await signIn('2fa@acme.io', 'correct horse battery');
  const consoleTab = page.waitForEvent('popup');
  await box.getByRole('button', { name: 'Continue in the Console' }).click();
  await expect((await consoleTab).getByText("The real window shows the Console's sign-in page here.")).toBeVisible();
  await expect(box.getByRole('status')).toContainText('Waiting for the Console');
  await box.getByRole('button', { name: 'Cancel' }).click();

  await signIn('dev@acme.io', 'correct horse battery');
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
});

test('a sign-up whose code is not entered before the deploy can finish while the app deploys and once it is live', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', deploy: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);

  await deployButton(page).click();
  const box = accountModal(page);
  await box.getByLabel('Email', { exact: true }).fill('ada@example.com');
  await box.getByLabel('Password').fill('a long enough password');
  await box.getByRole('button', { name: 'Create account and deploy to dev' }).click();
  await expect(box.getByLabel('6-digit code')).toBeFocused();

  // The deploy starts at once, and the code is asked for beside it.
  await box.getByRole('button', { name: 'Deploy to dev and enter the code later' }).click();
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

test('after deploying without an account the offer is on the failed screen, and the next deploy asks nothing', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({
    project: 'saas-starter',
    account: 'signed-out',
    deploy: 'fail',
    deployError: 'ExpiredToken: The security token included in the request is expired'
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await deployWithoutAccount(page);
  await expect(accountBox(page)).toContainText('see failed deploy errors and email you to help', { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Deploy again' })).toBeEnabled();

  await page.getByRole('button', { name: 'Change AWS profile or region' }).click();
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await expect(accountModal(page)).toHaveCount(0);
  await expect(accountBox(page)).toContainText('see failed deploy errors and email you to help', { timeout: 15_000 });
});

test('closing the offer starts nothing and gives the focus back to the Deploy button', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  const button = deployButton(page).filter({ visible: true }).first();
  await button.click();
  await expect(accountModal(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(accountModal(page)).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toHaveText('Deploy to dev');
  await expect(page).not.toHaveURL(/#run$/);
  // Closing is not a choice, even switched to signing in: the next click asks again, from the sign-up.
  await button.click();
  await expect(accountModal(page)).toBeVisible();
  await accountModal(page).getByRole('button', { name: 'I already have an account' }).click();
  await accountModal(page).getByRole('button', { name: 'Close dialog' }).first().click();
  await expect(accountModal(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/#run$/);
  await button.click();
  await expect(accountModal(page).getByRole('heading', { name: 'Create an optional Stacktape account' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(accountModal(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Deploy to dev' })).toBeVisible();
});

test('in a large window the account modal fits, takes a click and says what Stacktape costs', async ({
  page,
  startWizard
}) => {
  await page.setViewportSize({ width: 2560, height: 1305 });
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  const box = accountModal(page);
  await box.getByRole('button', { name: 'Create account and deploy to dev' }).click();
  await expect(box.getByLabel('Email', { exact: true })).toHaveAccessibleDescription('Enter your email address.');
  const overflow = await box
    .locator('.w-account-modal-body')
    .evaluate((body) => [body.scrollHeight - body.clientHeight, body.scrollWidth - body.clientWidth]);
  expect(overflow).toEqual([0, 0]);

  const table = box.getByRole('table', { name: 'What you get with a Stacktape account and without one.' });
  // This app runs in functions and has a database of its own.
  await expect(
    table.getByRole('row', { name: /^New function errors, one list .* Included Logs in terminal$/ })
  ).toBeVisible();
  await expect(
    table.getByRole('row', { name: /^Preview app per pull request Own link and database.* Included Own pipeline$/ })
  ).toBeVisible();
  await expect(box.getByText(/^Free while your Stacktape apps cost under \$200 a month on AWS/)).toBeVisible();
});

test('on a phone the account modal shows five rows over the form until the table is opened', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await deployButton(page).filter({ visible: true }).first().click();
  const box = accountModal(page);
  const rows = box.getByRole('table').getByRole('rowheader');
  await expect(rows).toHaveCount(5);
  await expect(box.getByText(/^Free while your Stacktape apps/)).toBeVisible();
  await expect(box.getByLabel('Email', { exact: true })).toBeInViewport({ ratio: 1 });
  await box.getByRole('button', { name: 'Show 2 more' }).click();
  await expect(rows).toHaveCount(7);
  await box.getByRole('button', { name: 'Show fewer' }).click();
  await expect(rows).toHaveCount(5);
});

test('signed in, the Deploy button deploys at once', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-in' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await expect(page.getByRole('region', { name: 'Deploy checklist' })).toBeVisible();
  await expect(page.getByText(/^Signed in as/)).toHaveCount(0);
  await fillSecrets(page);
  await deployButton(page).click();
  await expect(accountModal(page)).toHaveCount(0);
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
});

test('signed in with the AWS account not connected, the Deploy button connects it first, then deploys through the Console', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-in-unconnected', connect: 'held' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  // The summary says so before the click, with what it means behind the help mark.
  const summary = deploySummary(page);
  await expect(summary.locator('.w-summary-connect')).toContainText('Stacktape Console');
  await expect(summary.locator('.w-summary-connect')).toContainText('Connects acme-dev');
  await expect(summary.getByRole('button', { name: "Don't connect" })).toBeVisible();
  await summary.getByRole('button', { name: 'About connecting the AWS account' }).hover();
  await expect(page.locator('.stp-ui-tooltip')).toHaveText(
    "Adds one IAM role to AWS account 4815 1623 4200 through a small CloudFormation stack in eu-west-1, connecting every Stacktape stack in this account to the Stacktape Console (Acme) for logs, metrics, costs, deploy history, and Git-push deploys. Delete that stack in AWS to remove Stacktape's access."
  );
  await page.mouse.move(0, 0);

  await deployButton(page).click();
  await expect(accountModal(page)).toHaveCount(0);
  const progress = page.getByRole('complementary', { name: 'Deploy progress' });
  await expect(progress.locator('.r-head-label')).toHaveText(CONNECTING);
  await expect(progress).toContainText('Adding one IAM role in eu-west-1 for the Stacktape Console.');
  await expect(progress.getByRole('list', { name: 'Deploy steps' }).locator('.r-phase').first()).toContainText(
    CONNECTING
  );
  wizard.release('connect');
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('link', { name: 'Open in the Console' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect to the Console' })).toHaveCount(0);
});

test('signed in with the AWS account not connected, switching the connection off deploys as without it', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-in-unconnected' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  const summary = deploySummary(page);
  await summary.getByRole('button', { name: "Don't connect" }).click();
  await expect(summary.locator('.w-summary-connect')).toContainText("Won't connect");
  await expect(summary.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  // Nothing connected: the Live screen offers it.
  await expect(page.getByRole('link', { name: 'Open in the Console' })).toHaveCount(0);
  await expect(
    page.getByRole('region', { name: 'Stacktape Console' }).getByRole('button', { name: 'Connect to the Console' })
  ).toBeVisible();
});

test('a connection that fails before the deploy says so, the deploy completes, and Live offers it again', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({
    project: 'saas-starter',
    account: 'signed-in-unconnected',
    connect: 'fail',
    deploy: 'held'
  });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  const progress = page.getByRole('complementary', { name: 'Deploy progress' });
  await expect(progress.getByRole('status')).toHaveText(
    "Couldn't connect AWS account 4815 1623 4200 to Stacktape. Your deploy is still running without a Console connection, and you can connect later.",
    { timeout: 10_000 }
  );
  wizard.release('deploy');
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  const offer = page.getByRole('region', { name: 'Stacktape Console' });
  await expect(offer.getByText("Couldn't connect AWS account 4815 1623 4200 to the Console")).toBeVisible();
  await expect(offer).toContainText("Your app is live on AWS, and connecting won't redeploy it.");
  await expect(offer).toContainText('not authorized to perform: cloudformation:CreateStack');
  await expect(offer.getByRole('button', { name: 'Try connecting again' })).toBeEnabled();
  await expect(page.getByRole('link', { name: 'Open in the Console' })).toHaveCount(0);
});

test('signed in with the AWS account connected, the summary names the organization and nothing new', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-in-connected' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  const summary = deploySummary(page);
  await expect(summary.locator('dl')).toContainText('In the ConsoleAcme');
  await expect(summary.locator('.w-summary-connect')).toHaveCount(0);
  await fillSecrets(page);
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('link', { name: 'Open in the Console' })).toBeVisible();
});

test('a Console connection that fails says why, and can be tried again', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', account: 'signed-out', connect: 'fail' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await deployWithoutAccount(page);
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });

  const offer = page.getByRole('region', { name: 'Stacktape Console' });
  const consoleTab = page.waitForEvent('popup');
  await offer.getByRole('button', { name: 'Connect to the Console' }).click();
  await (await consoleTab).getByRole('button', { name: 'Signed in, one organization' }).click();
  await expect(offer.getByText("Couldn't connect AWS account 4815 1623 4200 to the Console")).toBeVisible({
    timeout: 10_000
  });
  await expect(offer).toContainText('not authorized to perform: cloudformation:CreateStack');
  await expect(offer).toContainText('Try again, or run stacktape connect later.');
  await expect(offer.getByRole('button', { name: 'Try connecting again' })).toBeEnabled();
});

test('a stage can sleep when unused: off at first, priced beside the awake cost, never for production', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'full-stack-fastapi', account: 'signed-out' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  const choice = page.locator('.rv-choice').filter({ hasText: 'Sleep when unused' });
  const cost = page.getByRole('region', { name: 'Estimated monthly cost' });
  await monthlyTotal(page).click();
  await expect(choice.getByRole('radio', { name: 'Off' })).toBeChecked();
  await expect(choice.locator('label', { hasText: /^On/ })).toContainText(/\$\d+\/mo asleep/);
  expect(await configYaml(page)).not.toContain('sleep');
  await expect(cost).not.toContainText('asleep');
  const awake = /\$\d+/.exec(await monthlyTotal(page).innerText())![0];
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'About Sleep when unused' }).hover();
  // This app's site is static and stays up, so what sleeps is the API behind it.
  const whatSleeps =
    "On non-production stages, your containers and database go to sleep after 30 minutes without API requests. The site keeps loading. The next API request starts waking them, and API calls fail for about 5–6 minutes until they're ready. AWS still charges for things like database storage, load balancers, and resources that stay running.";
  await expect(page.locator('.stp-ui-tooltip')).toHaveText(whatSleeps);
  await page.mouse.move(0, 0);

  await choice.locator('label', { hasText: /^On/ }).click();
  await expect(monthlyTotal(page)).toContainText(awake);
  await monthlyTotal(page).click();
  await expect(cost).toContainText(/\$\d+\/month asleep/);
  await page.keyboard.press('Escape');
  expect(await configYaml(page)).toContain('stackConfig:\n  sleep:\n    whenIdle: true\n');

  await continueToDeploy(page);
  await waitForTarget(page);
  const summary = page.getByRole('region', { name: 'Deploy summary' });
  const totals = summary.locator('dl');
  await expect(totals).toContainText(/Sleep when unused\$\d+\/month asleep/);
  const stage = page.getByRole('textbox', { name: 'Stage' });
  await stage.fill('production');
  await expect(totals).toContainText('Sleep when unusedOff for this stage');
  await expect(totals).toContainText(awake);
  await stage.fill('dev');
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await deployWithoutAccount(page);
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
  const live = page.getByRole('region', { name: 'Live' });
  await expect(live).toContainText('Sleep when unusedAfter 30 minutes');
  await live.getByRole('button', { name: 'About sleep' }).hover();
  await expect(page.locator('.stp-ui-tooltip')).toHaveText(whatSleeps);
});

test('an app whose only server is a function is not offered sleep', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  await page.goto(wizard.url);
  await analyzeAndReview(page);
  await expect(monthlyTotal(page)).toContainText(/\$\d+/);
  await expect(page.getByText('Sleep when unused')).toHaveCount(0);
});

/** Deploys the project as it was analysed, to `dev`, and waits for Live. */
const deployToLive = async (page: Page) => {
  await analyzeAndReview(page);
  await continueToDeploy(page);
  await waitForTarget(page);
  await fillSecrets(page);
  await deployButton(page).click();
  await expect(liveHeading(page)).toBeVisible({ timeout: 15_000 });
};

test('a GitHub pipeline gets its AWS role from one button that says first what it creates, and where', async ({
  page,
  startWizard
}) => {
  const wizard = await startWizard({ project: 'saas-starter', gitHost: 'github', pipelineAccess: 'held' });
  await page.goto(wizard.url);
  await deployToLive(page);
  await page.getByRole('button', { name: 'Create file' }).click();

  const access = page.locator('.w-steps-left > li').first();
  await expect(access).toContainText('Let GitHub deploy to AWS account 4815 1623 4200');
  await expect(access).toContainText(
    'Stacktape creates the IAM role saas-starter-dev-deploy with administrator access. Only pushes to main or master in acme/saas-starter can use it.'
  );
  await expect(page.getByText(/aws iam|aws configure|aws sso/)).toHaveCount(0);

  await access.getByRole('button', { name: 'Set up AWS access' }).click();
  await expect(access.getByText('Setting up AWS access…')).toBeVisible();
  wizard.release('pipeline-access');
  await expect(access).toContainText('Created role saas-starter-dev-deploy.', { timeout: 10_000 });
  await expect(page.getByText('arn:aws:iam::481516234200:role/saas-starter-dev-deploy')).toBeVisible();
});

test('a GitLab pipeline gets an access key, shown once and kept out of the state', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', gitHost: 'gitlab' });
  await page.goto(wizard.url);
  await deployToLive(page);
  await page.getByRole('button', { name: 'Create file' }).click();

  const access = page.locator('.w-steps-left > li').first();
  await expect(access).toContainText(
    'Stacktape creates the IAM user saas-starter-dev-deploy with administrator access, and an access key for GitLab.'
  );
  await access.getByRole('button', { name: 'Set up AWS access' }).click();
  await expect(access).toContainText('Created user saas-starter-dev-deploy with an access key.', { timeout: 10_000 });
  await expect(access.getByText('fake-secret-1')).toBeVisible();
  // The secret is in this page's memory only: not in the state any page can read.
  const state = await page.evaluate(async () => (await fetch('/api/state')).text());
  expect(state).not.toContain('fake-secret');
  expect(state).toContain('AKIAFAKE1');

  await access.getByRole('button', { name: 'I added it, hide the secret' }).click();
  await expect(access.getByText('fake-secret-1')).toHaveCount(0);
  await expect(access).toContainText('Its secret was shown once.');
  await access.getByRole('button', { name: 'Make a new key' }).click();
  await expect(access.getByText('fake-secret-2')).toBeVisible({ timeout: 10_000 });
});

test('a profile that may not change IAM is told so beside the button', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter', gitHost: 'github', pipelineAccess: 'denied' });
  await page.goto(wizard.url);
  await deployToLive(page);
  await page.getByRole('button', { name: 'Create file' }).click();
  await page.getByRole('button', { name: 'Set up AWS access' }).click();
  await expect(page.locator('.w-steps-left').getByRole('alert')).toContainText(
    'may not change IAM in account 481516234200 (AWS refused iam:CreateRole). Ask whoever manages this AWS account for IAM access'
  );
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('a step that cannot be drawn says so, and the CLI is told where our code broke', async ({ page, startWizard }) => {
  const wizard = await startWizard({ project: 'saas-starter' });
  // A state no step can draw stands in for a bug in one.
  await page.route('**/api/handshake*', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { state: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, state: { ...body.state, agents: 5 } } });
  });
  const reported = page.waitForRequest('**/api/page-crash');
  await page.goto(wizard.url);
  await expect(page.getByRole('heading', { name: "Couldn't load this step" })).toBeVisible();
  const request = await reported;
  expect((await request.response())?.status()).toBe(200);
  const crash = request.postDataJSON() as Record<string, unknown>;
  expect(crash).toMatchObject({ name: 'TypeError', screen: 'start', stopped: true });
  // Names survive the bundling, so the report says which component broke.
  expect(crash.stack).toMatch(/\bStartStep \(http:\/\/127\.0\.0\.1:\d+\/assets\/index\.js:\d+:\d+\)/);
});
