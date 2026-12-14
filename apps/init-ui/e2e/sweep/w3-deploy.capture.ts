import type { WizardScenario } from '../fixtures';
import { journey, type FlowContext } from './shoot';
import type { Size } from './output';
import { showFile } from './walk';
import {
  allowClipboard,
  breakRequest,
  choose,
  closeTip,
  continueToDeploy,
  deployButton,
  fillSecrets,
  holdRequest,
  isReady,
  nextAction,
  openTip,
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
  page.getByRole('button', { name: 'Change database migrations' }).click();
const anotherLogin = ({ page }: FlowContext) => page.getByRole('button', { name: 'Use another AWS profile' });
const typeKey = async ({ page }: FlowContext, secret: string) => {
  await page.getByRole('textbox', { name: 'Access key ID' }).fill('AKIAIOSFODNN7EXAMPLE');
  await page.getByRole('textbox', { name: 'Secret access key' }).fill(secret);
};
const WHOLE_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';

/** A help mark of the Deploy step, open. */
const shootHelp = async (
  context: FlowContext,
  shot: { title: string; note: string; sizes?: readonly Size[] },
  about: string
) => {
  // Where the mark does not exist, opening it would only fail.
  if (shot.sizes !== undefined && !shot.sizes.includes(context.size)) return;
  const mark = context.page
    .getByRole('button', { name: `About ${about}`, exact: true })
    .filter({ visible: true })
    .first();
  await context.shoot({ ...shot, overlay: true, hover: true, reach: () => openTip(context, mark) });
  await closeTip(context);
};

// ── Arriving ────────────────────────────────────────────────────────────────────────────────────────

flow('arriving', { ...NEW_CUSTOMER, aws: 'held', target: 'held' }, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await toReview(page);
  const write = await holdRequest(page, 'write');
  await shoot({
    title: 'Save and continue pressed',
    note: 'On Review they pressed Save and continue. stacktape.yml is being saved into their project (usually well under a second).',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Save and continue' }).click();
      await page.waitForTimeout(400);
    }
  });
  write();
  await page.locator('.w-deploy').waitFor();
  await shoot({
    title: 'Checking the AWS login',
    note: 'The Deploy step just opened. The CLI is still finding out which AWS account this machine is signed in to (usually a second or two).',
    reach: () => page.getByText('Checking your AWS account').first().waitFor()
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
  await shootHelp(
    context,
    { title: 'Help about the AWS account', note: 'They asked what "AWS account" means here.' },
    'the AWS account'
  );
  await shoot({
    title: 'AWS account list open',
    note: 'They opened the AWS account control. This machine has three AWS profiles: default (a key), acme-prod (company sign-in) and personal.',
    overlay: true,
    reach: async () => {
      await accountSelect(context).click();
      await page.getByRole('option').first().waitFor();
    }
  });
  const profile = await holdRequest(page, 'aws-profile');
  await shoot({
    title: 'Switching the AWS account',
    note: 'They picked the profile acme-prod. The CLI is checking which account that is.',
    reach: () => page.getByRole('option', { name: /acme-prod/ }).click()
  });
  profile();
  await shoot({
    title: 'Another AWS account picked',
    note: 'The profile acme-prod signs in to the company account acme-production through SSO.',
    reach: async () => {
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
  await stageField(context).fill('dev');
  await targetChecked(page);
  await shootHelp(context, { title: 'Help about stages', note: 'They asked what a stage is.' }, 'stages');
  await shoot({
    title: 'An AWS account without a name',
    note: 'They switched to the profile "personal", whose account has no alias, so only its number is known.',
    viewportOnly: true,
    reach: async () => {
      await accountSelect(context).click();
      await page.getByRole('option', { name: /personal/ }).click();
      await page.getByText('1122 3344 5566').first().waitFor();
      await targetChecked(page);
    }
  });
  await shoot({
    title: 'Region list open',
    note: 'They opened the region control.',
    overlay: true,
    reach: async () => {
      await page.locator('.w-target-region').click();
      await page.getByRole('option').first().waitFor();
    }
  });
  const rewriting = await holdRequest(page, 'write');
  await shoot({
    title: 'Region just changed',
    note: 'They picked Frankfurt. stacktape.yml is being written again and the stack checked in the new region (usually a second).',
    reach: async () => {
      await page.getByRole('option', { name: /eu-central-1/ }).click();
      await page.waitForTimeout(900);
    }
  });
  rewriting();
  await shoot({
    title: 'Region changed',
    note: 'The app now deploys to Frankfurt; the file was saved again.',
    viewportOnly: true,
    reach: async () => {
      await page.waitForTimeout(800);
      await targetChecked(page);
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
    title: 'Secrets opened again',
    note: 'Nothing is missing. They opened Secrets with Change two are in AWS already, and the optional one is left out.',
    reach: () => page.getByRole('button', { name: 'Change secrets' }).click()
  });
  await shoot({
    title: 'Replacing a saved secret',
    note: 'They opened Secrets and pressed Replace beside a secret that is in AWS.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Replace STRIPE_SECRET_KEY' }).click();
      await page.waitForTimeout(400);
    }
  });
});

flow('every secret removed', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Next link pressed',
    note: 'They pressed the "Next: enter STRIPE_SECRET_KEY" link, which takes them to the empty field.',
    viewportOnly: true,
    reach: async () => {
      await nextAction(page).click();
      await page.waitForTimeout(900);
    }
  });
  const removing = await holdRequest(page, 'secret-dismiss');
  await shoot({
    title: 'Secret being removed',
    note: 'They pressed Skip beside STRIPE_SECRET_KEY, a secret they leave out for now (usually well under a second).',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Skip STRIPE_SECRET_KEY' }).click();
      await page.waitForTimeout(400);
    }
  });
  removing();
  await shoot({
    title: 'Every secret removed',
    note: 'They pressed Skip beside every secret. The optional one had started left out.',
    reach: async () => {
      await page.getByRole('button', { name: 'Add STRIPE_SECRET_KEY' }).waitFor();
      await page.getByRole('button', { name: 'Skip AUTH_SECRET' }).click();
      await page.getByRole('button', { name: 'Add AUTH_SECRET' }).waitFor();
    }
  });
});

flow('secrets saved elsewhere', { ...NEW_CUSTOMER, existingSecrets: 'denied' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Secrets already saved in AWS',
    note: 'Their AWS login may not list secrets, so the page cannot look. They pressed "I already saved these in AWS".',
    reach: async () => {
      await page.getByRole('button', { name: 'I already saved these in AWS' }).click();
      await page.waitForTimeout(600);
      await page
        .getByRole('button', { name: 'Close secrets' })
        .click({ timeout: 1_000 })
        .catch(() => {});
    }
  });
  await shoot({
    title: 'Already saved, opened again',
    note: 'They opened the Secrets section again after saying they saved the secrets themselves.',
    viewportOnly: true,
    reach: () => page.getByRole('button', { name: 'Change secrets' }).click()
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
      await page.getByText("Couldn't save secrets").first().waitFor();
    }
  });
});

flow('migrations', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await allowClipboard(page);
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Migration section opened again',
    note: 'They pressed Change beside Database migrations.',
    reach: () => openMigrations(context)
  });
  await shoot({
    title: 'Terminal command open',
    note: 'They opened "Deploy from your terminal instead".',
    reach: () => page.getByRole('button', { name: 'Deploy from your terminal instead' }).click()
  });
  await shoot({
    title: 'Terminal command copied',
    note: 'They pressed Copy on the deploy command.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Copy deploy command' }).click();
      await page.waitForTimeout(200);
    }
  });
  await page.getByRole('button', { name: 'Deploy from your terminal instead' }).click();
  await shootHelp(
    context,
    { title: 'Help about database migrations', note: 'They asked what database migrations are.' },
    'database migrations'
  );
  await shootHelp(
    context,
    // A wide screen has the price in the summary beside the list, without a help mark.
    { title: 'Help about the price', note: 'They asked what the monthly price includes.', sizes: ['narrow', 'phone'] },
    'the cost estimate'
  );
  const answering = await holdRequest(page, 'answer');
  await shoot({
    title: 'Migration choice being applied',
    note: 'They chose "Right after each deploy"; the CLI is writing it into stacktape.yml (usually well under a second).',
    viewportOnly: true,
    reach: async () => {
      await choose(page, /Right after each deploy/);
      await page.waitForTimeout(500);
    }
  });
  answering();
  await shoot({
    title: 'Migration right after each deploy',
    note: 'They changed the choice to "Right after each deploy".',
    reach: async () => {
      await page.waitForTimeout(1500);
      await targetChecked(page);
    }
  });
  await shoot({
    title: 'Migration run by themselves',
    note: 'They changed the choice to "Run manually".',
    reach: async () => {
      await choose(page, /Run manually/);
      await page.waitForTimeout(1500);
      await targetChecked(page);
    }
  });
  await shoot({
    title: 'Migration command copied',
    note: 'They pressed Copy on the migration command.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Copy migration command' }).click();
      await page.waitForTimeout(200);
    }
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
    title: 'Connect AWS pressed',
    note: 'They pressed the "Next: connect AWS" link.',
    viewportOnly: true,
    reach: async () => {
      await nextAction(page).click();
      await page.waitForTimeout(900);
    }
  });
  await shoot({
    title: 'Company sign-in chosen',
    note: 'They chose to sign in through their company.',
    reach: () => choose(page, /Through my company/)
  });
  const checking = await holdRequest(page, 'recheck');
  await shoot({
    title: 'Checking for AWS again',
    note: 'They pressed Check again.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Check again' }).filter({ visible: true }).first().click();
      await page.waitForTimeout(300);
    }
  });
  checking();
  await shoot({
    title: 'Checked again, still no AWS',
    note: 'They pressed Check again; there is still no AWS login.',
    viewportOnly: true,
    reach: () => page.waitForTimeout(1500)
  });
  await shoot({
    title: 'Access key chosen',
    note: 'They chose to paste an access key.',
    reach: () => choose(page, /With an access key/)
  });
  await shoot({
    title: 'Access key in the wrong form',
    note: 'They chose an access key, and pasted only half of the secret.',
    reach: async () => {
      await typeKey(context, 'wJalrXUtnFEMI');
      await page.getByRole('button', { name: 'Use this key' }).click();
      await page.waitForTimeout(600);
    }
  });
  await shoot({
    title: 'Access key typed',
    note: 'They pasted an access key ID and its whole secret.',
    viewportOnly: true,
    reach: () => typeKey(context, WHOLE_KEY)
  });
  await shoot({
    title: 'No AWS account yet opened',
    note: 'They opened "No AWS account yet?" (the access key form is open above it).',
    reach: () => page.getByRole('button', { name: 'No AWS account yet?' }).click()
  });
  const saving = await holdRequest(page, 'aws-keys');
  await shoot({
    title: 'Access key being saved',
    note: 'They pressed Use this key.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Use this key' }).click();
      await page.waitForTimeout(300);
    }
  });
  saving();
  await shoot({
    title: 'AWS just connected',
    note: 'They pasted the whole key.',
    reach: async () => {
      await page.getByText('acme-dev').first().waitFor();
      await targetChecked(page);
    }
  });
});

flow('company sign-in from the page', { ...NEW_CUSTOMER, aws: 'no-credentials', awsSso: 'held' }, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await toDeploy(page);
  await choose(page, /Through my company/);
  await shoot({
    title: 'Company start URL typed',
    note: 'There is no AWS login on this machine. They chose to sign in through their company and typed its AWS access portal URL.',
    reach: () => page.getByRole('textbox', { name: 'AWS access portal URL' }).fill('https://acme.awsapps.com/start')
  });
  await shoot({
    title: 'Company sign-in running',
    note: 'They pressed Sign in. The company sign-in page opened in another tab and waits for them there.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByText('WDJB-MJHT').waitFor();
    }
  });
  wizard.release('aws-sso');
  await shoot({
    title: 'Company accounts to choose',
    note: 'They approved the sign-in in the other tab. They can use three AWS accounts.',
    viewportOnly: true,
    reach: () => page.getByText('Choose an account', { exact: true }).waitFor()
  });
  await shoot({
    title: 'Company account and role chosen',
    note: 'They chose the account Acme production; it offers three roles and AdministratorAccess is preselected.',
    viewportOnly: true,
    reach: async () => {
      await page.getByText('Choose an account', { exact: true }).click();
      await page.getByRole('option', { name: /Acme production/ }).click();
      await page.locator('.w-path-body').getByText('AdministratorAccess').waitFor();
    }
  });
  await shoot({
    title: 'Company sign-in saved as a profile',
    note: 'They pressed Use this account. The sign-in was saved as an AWS profile and the deploy uses it.',
    reach: async () => {
      await page.getByRole('button', { name: 'Use this account' }).click();
      await page.getByRole('button', { name: 'Use this account' }).waitFor({ state: 'detached', timeout: 10_000 });
      await targetChecked(page);
    }
  });
});

flow(
  'company start URL refused',
  { ...NEW_CUSTOMER, aws: 'no-credentials', awsSso: 'bad-start-url' },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Company start URL refused',
      note: 'They typed a start URL that AWS does not know and pressed Sign in.',
      reach: async () => {
        await choose(page, /Through my company/);
        await page.getByRole('textbox', { name: 'AWS access portal URL' }).fill('https://acme.awsapps.com/start');
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page
          .getByText(/AWS refused the sign-in/)
          .first()
          .waitFor();
      }
    });
  }
);

flow(
  'access key that cannot be saved',
  { ...NEW_CUSTOMER, aws: 'no-credentials', awsKeys: 'fail' },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Access key could not be saved',
      note: 'They pasted an access key and pressed Use this key, but the CLI could not write the AWS credentials file.',
      reach: async () => {
        await choose(page, /With an access key/);
        await typeKey(context, WHOLE_KEY);
        await page.getByRole('button', { name: 'Use this key' }).click();
        await page.locator('.w-keys .is-wrong').first().waitFor();
      }
    });
  }
);

flow(
  'access key AWS does not accept',
  { ...NEW_CUSTOMER, aws: 'no-credentials', awsKeys: 'not-accepted' },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Saved access key not accepted',
      note: 'They pasted an access key with a typo and pressed Use this key. It was saved, but AWS does not accept it.',
      reach: async () => {
        await choose(page, /With an access key/);
        await typeKey(context, WHOLE_KEY);
        await page.getByRole('button', { name: 'Use this key' }).click();
        await page.getByText('AWS rejected this access key. Check the fields below.').first().waitFor();
      }
    });
  }
);

flow('expired AWS session', { ...NEW_CUSTOMER, aws: 'rejected' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Expired AWS session',
    note: 'The AWS session of the default profile expired. Two other profiles on this machine still work.'
  });
  await shoot({
    title: 'Expired session, another login opened',
    note: 'They opened "Use another AWS profile".',
    reach: () => anotherLogin(context).click()
  });
  await shoot({
    title: 'Expired session, profile list open',
    note: 'They opened the AWS account control to pick a profile that works.',
    overlay: true,
    reach: async () => {
      await anotherLogin(context).click();
      await page.evaluate(() => window.scrollTo(0, 0));
      await accountSelect(context).click();
      await page.getByRole('option').first().waitFor();
    }
  });
  await shoot({
    title: 'Expired session fixed with another profile',
    note: 'They picked the profile acme-prod, which works.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('option', { name: /acme-prod/ }).click();
      await page.getByText('acme-production').first().waitFor();
      await targetChecked(page);
    }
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

flow('AWS key not valid', { ...NEW_CUSTOMER, aws: 'invalid', singleProfile: true }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'AWS key not valid',
    note: 'The AWS key on this machine was deleted in AWS: AWS answers that the token is invalid.'
  });
});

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
  ['Blocked by a delete in progress', 'AWS is deleting the stack right now.', { targetStatus: 'DELETE_IN_PROGRESS' }],
  [
    'Blocked by a change in progress',
    'Another deploy of the same stack is running.',
    { targetStatus: 'UPDATE_IN_PROGRESS' }
  ],
  ['Blocked by a failed delete', 'An earlier delete of the stack failed.', { targetStatus: 'DELETE_FAILED' }],
  [
    'Blocked by a stuck update',
    'The last update failed and AWS could not roll it back.',
    { targetStatus: 'UPDATE_ROLLBACK_FAILED' }
  ],
  [
    'Blocked by a stuck import',
    'An import of resources into the stack failed and could not be undone.',
    { targetStatus: 'IMPORT_ROLLBACK_FAILED' }
  ],
  [
    'Blocked by an unknown status',
    'The stack is in a state Stacktape does not deploy over (REVIEW_FAILED).',
    { targetStatus: 'REVIEW_FAILED' }
  ],
  [
    'Blocked by another tool',
    'A stack with this name exists that Stacktape did not create.',
    { targetReason: 'foreign-stack', targetStatus: 'CREATE_COMPLETE' }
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
    if (title !== 'Blocked by a failed first deploy') return;
    await context.shoot({
      title: 'Blocked, checked again',
      note: 'They pressed Check again, but the stack is still there.',
      viewportOnly: true,
      reach: async () => {
        await context.page.getByRole('button', { name: 'Check again' }).click();
        await context.page.waitForTimeout(1500);
      }
    });
  });
}

flow('stack could not be checked', { ...NEW_CUSTOMER, target: 'unverified' }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'Stack could not be checked',
    note: 'The read-only check of the stack failed (their AWS user may not look at CloudFormation, or the network dropped).'
  });
});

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
  await shoot({
    title: 'FastAPI values that are filled in',
    note: 'They opened the values that were filled in for them. The admin password of their own app is readable and can be copied.',
    reach: () => page.getByRole('button', { name: /more already set/ }).click()
  });
  await shoot({
    title: 'FastAPI project ready',
    note: 'They entered the three mail settings their .env file leaves empty. Nothing is left to do: the API and the site can be deployed.',
    reach: async () => {
      await page.getByRole('button', { name: /more already set/ }).click();
      await page.getByRole('button', { name: /notes? about/ }).click();
      await page.getByRole('textbox', { name: 'Value for SMTP_HOST' }).fill('smtp.postmarkapp.com');
      await page.getByRole('textbox', { name: 'Value for SMTP_USER' }).fill('acme-mailer');
      await readyToDeploy(page);
    }
  });
});

flow('Go project', { ...NEW_CUSTOMER, project: 'go-clean-template' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Go project on Deploy',
    note: 'A Go API whose compose.yml also runs RabbitMQ and NATS, which Stacktape does not create. This is the Deploy step as it opens.'
  });
  await shoot({
    title: 'Go project ready',
    note: 'Nothing is left to do for the Go project.',
    reach: async () => {
      await page.getByRole('textbox', { name: /^Value for NATS/ }).fill('nats://nats.example.com:4222');
      await page.getByRole('textbox', { name: /^Value for RMQ/ }).fill('amqps://user@rabbitmq.example.com:5671');
      await readyToDeploy(page);
    }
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
  const notes = page.getByRole('button', { name: /notes? (about|from)/ });
  await shoot({
    title: 'Epic Stack notes opened',
    note: 'They opened the notes at the end of the card.',
    reach: () => notes.click()
  });
  await shoot({
    title: 'Epic Stack ready',
    note: 'They entered the four secrets. Nothing is left to do for the Remix app.',
    reach: async () => {
      await notes.click();
      await readyToDeploy(page);
    }
  });
});

// ── Files and prices ────────────────────────────────────────────────────────────────────────────────

flow('existing configuration', { ...NEW_CUSTOMER, existingConfig: true }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'Deploy beside an existing configuration',
    note: 'The project already had a stacktape.yml, so the new configuration was saved beside it.'
  });
});

flow('TypeScript configuration', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toReview(page);
  await showFile(page);
  await shoot({
    title: 'Deploy with a TypeScript configuration',
    note: 'On Review they chose TypeScript, so the file is stacktape.ts.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('tab', { name: /^(TypeScript|TS)$/ }).click();
      await page.locator('#config-file .view-lines', { hasText: 'defineConfig' }).waitFor({ timeout: 20_000 });
      await continueToDeploy(page);
      await targetChecked(page);
    }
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
    await page.locator('#config-file .ws-editor-status', { hasText: 'Discard edits' }).waitFor();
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
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Price not available',
    note: 'The configuration could not be priced.',
    viewportOnly: true
  });
  await shoot({
    title: 'Ready without a price',
    note: 'Nothing is left to do, but the price is not known.',
    reach: () => readyToDeploy(page)
  });
  await shootHelp(
    context,
    { title: 'Help about the missing price', note: 'They asked why there is no price.' },
    'the cost estimate'
  );
});

flow(
  'long project name',
  { ...NEW_CUSTOMER, projectName: 'northwind-customer-portal-and-billing-platform' },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({ title: 'Long project name on Deploy', note: 'A project with a very long name.' });
    await shoot({
      title: 'Long project name ready',
      note: 'The same project, with nothing left to do and the terminal command open.',
      reach: async () => {
        await readyToDeploy(page);
        await page.getByRole('button', { name: 'Deploy from your terminal instead' }).click();
      }
    });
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

// ── Leaving, coming back, and errors ────────────────────────────────────────────────────────────────

flow('back to Review and again', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await fillSecrets(page);
  await stageField(context).fill('staging');
  await page.waitForTimeout(800);
  await shoot({
    title: 'Back on Review from Deploy',
    note: 'They typed a secret and the stage "staging" on Deploy, then pressed Review in the steps at the top.',
    viewportOnly: true,
    reach: async () => {
      await page
        .getByRole('navigation', { name: 'Wizard steps' })
        .getByRole('button', { name: /Review/ })
        .click();
      await page.getByRole('button', { name: 'Save and continue' }).waitFor();
    }
  });
  await shoot({
    title: 'Deploy again after going back',
    note: 'They came back to Deploy from Review. Before, they had typed the Stripe key and the stage "staging".',
    reach: async () => {
      await continueToDeploy(page);
      await targetChecked(page);
    }
  });
  await shoot({
    title: 'Left while secrets were being saved',
    note: 'They pressed Deploy, went to Review while the secrets were being saved, and came back. The secrets are saved; nothing was deployed.',
    reach: async () => {
      const release = await holdRequest(page, 'secret');
      await deployButton(page).click();
      await page.getByRole('button', { name: 'Saving secrets…' }).filter({ visible: true }).waitFor();
      await page
        .getByRole('navigation', { name: 'Wizard steps' })
        .getByRole('button', { name: /Review/ })
        .click();
      await page.getByRole('button', { name: 'Save and continue' }).waitFor();
      release();
      await page.waitForTimeout(600);
      await continueToDeploy(page);
      await targetChecked(page);
    }
  });
  await shoot({
    title: 'Deploy after a page reload',
    note: 'They reloaded the page on the Deploy step, after typing the Stripe key and the stage "staging".',
    viewportOnly: true,
    reach: async () => {
      await page.reload();
      await page.locator('.w-deploy').waitFor();
      await targetChecked(page);
    }
  });
});

flow('requests that fail', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toReview(page);
  const write = await breakRequest(page, 'write');
  await shoot({
    title: 'File could not be saved',
    note: 'They pressed Save and continue, but stacktape.yml could not be saved.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Save and continue' }).click();
      await page.getByText("Couldn't save the file").first().waitFor();
    }
  });
  await write();
  await continueToDeploy(page);
  await targetChecked(page);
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
