import type { WizardScenario } from '../fixtures';
import { journey, type FlowContext } from './shoot';
import {
  breakRequest,
  choose,
  continueToDeploy,
  deployButton,
  fillSecrets,
  holdRequest,
  isReady,
  nextAction,
  readyToDeploy,
  targetChecked,
  toDeploy,
  toReview
} from './deploy-walk';

const { flow } = journey('w3-deploy');

/** The customer the sweep judges for: a Next.js app, Claude Code on the machine, no Stacktape account. */
const NEW_CUSTOMER: WizardScenario = {
  project: 'saas-starter',
  account: 'signed-out',
  agents: ['claude-code'],
  gitHost: 'github'
};

const stageField = ({ page }: FlowContext) => page.getByRole('textbox', { name: 'Stage' });
const accountSelect = ({ page }: FlowContext) => page.getByTestId('aws-target-switch');
const openMigrations = ({ page }: FlowContext) =>
  page.getByRole('button', { name: 'Change: database migrations' }).click();

// ── Arriving ────────────────────────────────────────────────────────────────────────────────────────

flow('arriving', { ...NEW_CUSTOMER, aws: 'held', target: 'held' }, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await toReview(page);
  await continueToDeploy(page);
  await shoot({
    title: 'Checking the AWS login',
    note: 'The Deploy step just opened. The CLI is still finding out which AWS account this machine is signed in to (usually a second or two).',
    reach: () => page.getByText('Checking the AWS account').first().waitFor()
  });
  wizard.release('aws');
  await shoot({
    title: 'Checking the stack',
    note: 'AWS answered who they are. The CLI now looks, read-only, whether a stack with this name exists already (usually a second).',
    reach: () => accountSelect(context).waitFor()
  });
  wizard.release('target');
  await targetChecked(page);
  await shoot({
    title: 'Deploy as it first opens',
    note: 'The Next.js app needs two secrets and has database migrations. AWS works on this machine; nothing is deployed yet. They have done nothing on this step so far.'
  });
  await shoot({
    title: 'Deploy pressed with something missing',
    note: 'They pressed Deploy to dev before entering the Stripe key. The page took them to the empty field.',
    viewportOnly: true,
    reach: async () => {
      await deployButton(page).click();
      await page.waitForTimeout(600);
    }
  });
  await fillSecrets(page);
  await isReady(page);
  await shoot({
    title: 'Ready to deploy',
    note: 'They entered the Stripe key. The session key already held a random value. Nothing is left to do.'
  });
  const saving = await holdRequest(page, 'secret');
  await shoot({
    title: 'Deploy pressed',
    note: 'They pressed Deploy to dev. The secrets are saved in AWS first.',
    viewportOnly: true,
    reach: async () => {
      await deployButton(page).click();
      await page.waitForTimeout(500);
    }
  });
  saving();
});

// ── Where it deploys ────────────────────────────────────────────────────────────────────────────────

flow('where it deploys', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'AWS account list open',
    note: 'They opened the AWS account control. This machine has three AWS profiles: default (a key), acme-prod (company sign-in) and personal.',
    overlay: true,
    reach: async () => {
      await accountSelect(context).click();
      await page.getByRole('option').first().waitFor();
    }
  });
  await shoot({
    title: 'Another AWS account picked',
    note: 'The profile acme-prod signs in to the company account acme-production through SSO.',
    reach: async () => {
      await page.getByRole('option', { name: /acme-prod/ }).click();
      await page.getByText('acme-production').first().waitFor();
      await targetChecked(page);
    }
  });
  await shoot({
    title: 'Use another account opened',
    note: 'They pressed "Use another account" under the AWS account.',
    viewportOnly: true,
    reach: () => page.getByRole('button', { name: 'Use another account' }).click()
  });
  await page.getByRole('button', { name: 'Use another account' }).click();
  await shoot({
    title: 'Stage emptied',
    note: 'They deleted the stage name, then pressed Deploy.',
    viewportOnly: true,
    reach: async () => {
      await stageField(context).fill('');
      await nextAction(page).click();
      await page.waitForTimeout(700);
    }
  });
  await shoot({
    title: 'Stage production typed',
    note: 'They typed "production" as the stage.',
    reach: async () => {
      await stageField(context).fill('production');
      await page.waitForTimeout(1200);
    }
  });
  await shoot({
    title: 'Stage name too long or with other characters',
    note: 'They typed "Feature/Login Page 2". The field keeps only 12 lowercase letters, digits and dashes.',
    viewportOnly: true,
    reach: async () => {
      await stageField(context).fill('');
      await stageField(context).pressSequentially('Feature/Login Page 2');
      await page.waitForTimeout(1200);
    }
  });
});

// ── Secrets and migrations ──────────────────────────────────────────────────────────────────────────

flow('secrets', { ...NEW_CUSTOMER, existingSecrets: ['stripe_secret_key', 'auth_secret'] }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Secrets that are in AWS already',
    note: 'An earlier deploy saved both secrets in this AWS account. Nothing is missing.',
    viewportOnly: true
  });
  await shoot({
    title: 'Replacing a saved secret',
    note: 'They opened Secrets and pressed Replace beside a secret that is in AWS.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Change: secrets' }).click();
      await page.getByRole('button', { name: 'Replace STRIPE_SECRET_KEY' }).click();
      await page.waitForTimeout(400);
    }
  });
});

flow('a secret that cannot be saved', { ...NEW_CUSTOMER, secrets: 'fail' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await readyToDeploy(page);
  await shoot({
    title: 'Secret could not be saved',
    note: 'They pressed Deploy to dev. Their AWS user may not write to Secrets Manager.',
    reach: async () => {
      await deployButton(page).click();
      await page.getByText('not allowed to save secrets').first().waitFor();
    }
  });
});

flow('migrations', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Migration section opened again',
    note: 'They pressed Change beside Database migrations.',
    reach: () => openMigrations(context)
  });
  await shoot({
    title: 'Terminal command open',
    note: 'They opened "Deploy from a terminal instead".',
    reach: () => page.getByRole('button', { name: 'Deploy from a terminal instead' }).click()
  });
});

flow('no Docker', { ...NEW_CUSTOMER, docker: false }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Migrations without Docker',
    note: 'Docker is not running on this machine. They pressed Change beside Database migrations.',
    reach: () => openMigrations(context)
  });
});

// ── AWS does not work ───────────────────────────────────────────────────────────────────────────────

flow('no AWS credentials', { ...NEW_CUSTOMER, aws: 'no-credentials' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'No AWS credentials',
    note: 'There is no AWS login on this machine. This is the Deploy step as it opens.'
  });
  await shoot({
    title: 'Company sign-in chosen',
    note: 'They chose to sign in through their company.',
    reach: () => choose(page, /Through my company/)
  });
  await shoot({
    title: 'Checked again, still no AWS',
    note: 'They pressed Check again; there is still no AWS login.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Check again' }).filter({ visible: true }).first().click();
      await page.waitForTimeout(1500);
    }
  });
  await shoot({
    title: 'Access key in the wrong form',
    note: 'They chose an access key, and pasted only half of the secret.',
    reach: async () => {
      await choose(page, /With an access key/);
      await page.getByRole('textbox', { name: 'Access key ID' }).fill('AKIAIOSFODNN7EXAMPLE');
      await page.getByRole('textbox', { name: 'Secret access key' }).fill('wJalrXUtnFEMI');
      await page.getByRole('button', { name: 'Use this key' }).click();
      await page.waitForTimeout(600);
    }
  });
  await shoot({
    title: 'AWS just connected',
    note: 'They pasted the whole key.',
    reach: async () => {
      await page.getByRole('textbox', { name: 'Secret access key' }).fill('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
      await page.getByRole('button', { name: 'Use this key' }).click();
      await page.getByText('acme-dev').first().waitFor();
      await targetChecked(page);
    }
  });
});

flow('expired AWS session', { ...NEW_CUSTOMER, aws: 'rejected' }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'Expired AWS session',
    note: 'The AWS session of the default profile expired. Two other profiles on this machine still work.'
  });
});

flow(
  'expired AWS session, company sign-in',
  { ...NEW_CUSTOMER, aws: 'rejected', profileKind: 'sso', singleProfile: true },
  async (context) => {
    await context.start();
    await toDeploy(context.page);
    await context.shoot({
      title: 'Expired AWS session with one profile',
      note: 'The only AWS profile signs in through the company, and its session expired.'
    });
  }
);

flow('AWS access denied', { ...NEW_CUSTOMER, aws: 'denied', singleProfile: true }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'AWS access denied',
    note: 'AWS knows this login, but the organization does not allow it to do this.'
  });
});

// ── The stack already there ─────────────────────────────────────────────────────────────────────────

flow(
  'stack already there',
  {
    ...NEW_CUSTOMER,
    target: 'updateable',
    deployed: [
      { name: 'app', type: 'nextjs-web' },
      { name: 'oldDatabase', type: 'relational-database' }
    ]
  },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Stack already there',
      note: 'This app already runs on dev. The new file has another database, so this deploy deletes the old one.'
    });
    await shoot({
      title: 'Ready to update',
      note: 'They entered the Stripe key and ticked that the old database may be deleted.',
      reach: async () => {
        await fillSecrets(page);
        await page.locator('.w-update-consent label').filter({ visible: true }).first().click();
        await isReady(page);
      }
    });
  }
);

flow('stack that appears', { ...NEW_CUSTOMER, target: 'appears' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await readyToDeploy(page);
  await shoot({
    title: 'Deploy pressed, but the stack changed',
    note: 'They pressed Deploy to dev. Meanwhile a colleague deployed the same app to dev.',
    reach: async () => {
      await deployButton(page).click();
      await page.waitForTimeout(2500);
    }
  });
});

for (const [title, what, scenario] of [
  [
    'Blocked by a failed first deploy',
    'An earlier first deploy failed and left its stack behind (ROLLBACK_COMPLETE).',
    { targetStatus: 'ROLLBACK_COMPLETE' }
  ],
  [
    'Blocked by a change in progress',
    'Another deploy of the same stack is running.',
    { targetStatus: 'UPDATE_IN_PROGRESS' }
  ],
  [
    'Blocked by another project',
    'A stack with this name belongs to another Stacktape project.',
    { targetReason: 'identity-mismatch', targetStatus: 'CREATE_COMPLETE' }
  ],
  [
    'Blocked by missing stack data',
    'AWS did not describe the stack completely.',
    { targetReason: 'incomplete-stack-data', targetStatus: 'CREATE_COMPLETE' }
  ]
] as Array<[string, string, Partial<WizardScenario>]>) {
  flow(title, { ...NEW_CUSTOMER, target: 'blocked', ...scenario }, async (context) => {
    await context.start();
    // Not `toDeploy`: while another change runs, the check goes on.
    await toReview(context.page);
    await continueToDeploy(context.page);
    await context.page.waitForTimeout(2_500);
    await context.shoot({ title, note: `${what} This is the Deploy step as it opens.`, viewportOnly: true });
  });
}

// ── Other projects and files ────────────────────────────────────────────────────────────────────────

flow('FastAPI project', { ...NEW_CUSTOMER, project: 'full-stack-fastapi' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'FastAPI project on Deploy',
    note: 'A FastAPI project with a Docker Compose file. Its .env file already sets most values.'
  });
  await shoot({
    title: 'FastAPI notes opened',
    note: 'They opened the notes at the end of the card.',
    reach: () => page.getByRole('button', { name: /notes? about/ }).click()
  });
});

flow('Remix project with SQLite', { ...NEW_CUSTOMER, project: 'epic-stack' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Epic Stack on Deploy',
    note: 'A Remix app whose SQLite database is only reachable from inside the running app.'
  });
});

flow(
  'configuration edited by hand',
  NEW_CUSTOMER,
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toReview(page);
    await page.locator('.monaco-editor .view-line').first().click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n# tuned by hand\n');
    await page.locator('#config-file .ws-editor-status', { hasText: 'Edited by hand' }).waitFor();
    await continueToDeploy(page);
    await targetChecked(page);
    await shoot({
      title: 'Deploy of a hand-edited configuration',
      note: 'On Review they typed a line into stacktape.yml. From then on the file is theirs.'
    });
  },
  // A phone does not show the file.
  { sizes: ['desktop', 'narrow'] }
);

flow('price not available', { ...NEW_CUSTOMER, price: false }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'Price not available',
    note: 'The configuration could not be priced.',
    viewportOnly: true
  });
});

flow(
  'long project name',
  { ...NEW_CUSTOMER, projectName: 'northwind-customer-portal-and-billing-platform' },
  async (context) => {
    await context.start();
    await toDeploy(context.page);
    await context.shoot({ title: 'Long project name on Deploy', note: 'A project with a very long name.' });
  }
);

flow('signed in to Stacktape', { ...NEW_CUSTOMER, account: 'signed-in' }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'Deploy when signed in to Stacktape',
    note: 'This machine is signed in to a Stacktape account.',
    viewportOnly: true
  });
});

// ── Errors ──────────────────────────────────────────────────────────────────────────────────────────

flow('requests that fail', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  const answer = await breakRequest(page, 'answer');
  await shoot({
    title: 'A choice could not be applied',
    note: 'They chose another time for the migrations, but the CLI did not take it.',
    viewportOnly: true,
    reach: async () => {
      await openMigrations(context);
      await choose(page, /Right after each deploy/);
      await page.waitForTimeout(1200);
    }
  });
  await answer();
  await readyToDeploy(page);
  const deploy = await breakRequest(page, 'deploy');
  await shoot({
    title: 'Deploy could not be started',
    note: 'They pressed Deploy to dev, but the CLI did not answer.',
    viewportOnly: true,
    reach: async () => {
      await deployButton(page).click();
      await page.getByText('start the deploy').filter({ visible: true }).first().waitFor();
    }
  });
  await deploy();
});

flow('the CLI stops', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await toDeploy(page);
  await shoot({
    title: 'Connection lost on Deploy',
    note: 'They stopped stacktape init in the terminal.',
    reach: async () => {
      await wizard.stop();
      await page.waitForTimeout(6_000);
    }
  });
});
