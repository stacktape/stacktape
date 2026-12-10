import type { WizardScenario } from '../fixtures';
import type { Size } from './output';
import { journey, type FlowContext } from './shoot';
import {
  allowClipboard,
  breakRequest,
  choose,
  closeTip,
  continueToDeploy,
  deployButton,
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

const SCREENS: readonly Size[] = ['desktop', 'narrow'];

/** The customer the sweep judges for: a Next.js app, Claude Code on the machine, no Stacktape account. */
const NEW_CUSTOMER: WizardScenario = {
  project: 'saas-starter',
  account: 'signed-out',
  agents: ['claude-code'],
  gitHost: 'github'
};

const secretRow = ({ page }: FlowContext, name: string) => page.locator(`#secret-${name}`);
const stageField = ({ page }: FlowContext) => page.getByRole('textbox', { name: 'Stage' });
const accountSelect = ({ page }: FlowContext) => page.getByTestId('aws-target-switch');
const info = ({ page }: FlowContext, about: string) =>
  page
    .getByRole('button', { name: `About ${about}`, exact: true })
    .filter({ visible: true })
    .first();

/** A tooltip of the Deploy step, open. */
const shootTip = async (
  context: FlowContext,
  shot: { title: string; note: string; sizes?: readonly Size[] },
  trigger: () => ReturnType<typeof info>
) => {
  // Where the state does not exist, opening it would only fail.
  if (shot.sizes !== undefined && !shot.sizes.includes(context.size)) return;
  await context.shoot({ ...shot, overlay: true, hover: true, reach: () => openTip(context, trigger()) });
  await closeTip(context);
};

// ── Arriving ────────────────────────────────────────────────────────────────────────────────────────

flow('arriving', { ...NEW_CUSTOMER, aws: 'held', target: 'held' }, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await toReview(page);
  const write = await holdRequest(page, 'write');
  await shoot({
    title: 'Continue to deploy pressed',
    note: 'On Review they pressed Continue to deploy. stacktape.yml is being saved into their project (usually well under a second).',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Continue to deploy' }).click();
      await page.waitForTimeout(400);
    }
  });
  write();
  await page.locator('.w-deploy').waitFor();
  await shoot({
    title: 'Checking the AWS login',
    note: 'The Deploy step just opened. The CLI is still finding out which AWS account this machine is signed in to (usually a second or two).',
    reach: () => page.getByText('Checking the AWS credentials on this machine').first().waitFor()
  });
  wizard.release('aws');
  await shoot({
    title: 'Checking the stack',
    note: 'AWS answered who they are. The CLI now looks, read-only, whether a stack with this name exists already (usually a second).',
    reach: () => page.getByTestId('aws-target-switch').waitFor()
  });
  wizard.release('target');
  await targetChecked(page);
  await shoot({
    title: 'Deploy as it first opens',
    note: 'The Next.js app needs three secrets and has database migrations. AWS works on this machine; nothing is deployed yet. They have done nothing on this step so far.'
  });
});

// ── Where it deploys ────────────────────────────────────────────────────────────────────────────────

flow('where it deploys', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);

  await shootTip(
    context,
    { title: 'Help about the AWS account', note: 'They asked what "AWS account" means here.' },
    () => info(context, 'the AWS account')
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
    note: 'The profile acme-prod signs in to the company account acme-production through SSO. The secrets must be saved again, in that account.',
    reach: async () => {
      await page.getByText('acme-production').first().waitFor();
      await targetChecked(page);
    }
  });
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
  await shootTip(context, { title: 'Help about stages', note: 'They asked what a stage is.' }, () =>
    info(context, 'stages')
  );
  await shoot({
    title: 'Stage emptied',
    note: 'They deleted the stage name.',
    viewportOnly: true,
    reach: async () => {
      await stageField(context).fill('');
      await page.waitForTimeout(700);
    }
  });
  await shoot({
    title: 'Stage production typed',
    note: 'They typed "production" as the stage.',
    viewportOnly: true,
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

flow('one AWS profile', { ...NEW_CUSTOMER, singleProfile: true }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'One AWS profile, list open',
    note: 'This machine has only the default AWS profile. They opened the AWS account control.',
    overlay: true,
    reach: () => accountSelect(context).click()
  });
});

// ── Secrets ─────────────────────────────────────────────────────────────────────────────────────────

flow('secrets', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  const field = (name: string) => page.getByRole('textbox', { name: `Value for ${name}` });

  await shootTip(context, { title: 'Help about secrets', note: 'They asked where the secrets go.' }, () =>
    info(context, 'secrets')
  );
  await shootTip(
    context,
    {
      title: 'Why a secret may not be needed',
      note: 'They pointed at (tapped) "May not be needed" beside STRIPE_WEBHOOK_SECRET.'
    },
    () => secretRow(context, 'stripe_webhook_secret').locator('.w-secret-maybe')
  );
  await shootTip(
    context,
    {
      title: 'What Random on a secret means',
      note: 'They pointed at (tapped) "Random" in the AUTH_SECRET field. On a phone the tap also makes a new value.'
    },
    () => secretRow(context, 'auth_secret').locator('.w-draft-tag')
  );
  await shoot({
    title: 'What the cross on a secret does',
    note: 'They pointed at the × at the end of the STRIPE_WEBHOOK_SECRET row.',
    overlay: true,
    hover: true,
    sizes: SCREENS,
    reach: () => openTip(context, secretRow(context, 'stripe_webhook_secret').locator('.w-secret-remove'))
  });
  await closeTip(context);
  await shoot({
    title: 'Next link pressed',
    note: 'They pressed the "Next: enter 2 values" link (on a phone, the button in the bar), which takes them to the first empty field.',
    viewportOnly: true,
    reach: async () => {
      await nextAction(page).click();
      await page.waitForTimeout(900);
    }
  });
  await shoot({
    title: 'One secret typed',
    note: 'They pasted the Stripe secret key. AUTH_SECRET was already filled with a random value.',
    reach: () => field('stripe_secret_key').fill('sk_test_51NxExampleExampleExample')
  });
  const saving = await holdRequest(page, 'secret');
  await shoot({
    title: 'Secrets being saved',
    note: 'They pressed Save 2 secrets; the values are on their way to AWS Secrets Manager.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: /^Save 2 secrets/ }).click();
      await page.waitForTimeout(400);
    }
  });
  saving();
  await shoot({
    title: 'Two of three secrets saved',
    note: 'Two secrets are saved in AWS. STRIPE_WEBHOOK_SECRET has no value yet.',
    reach: () => secretRow(context, 'stripe_secret_key').locator('.w-saved').waitFor()
  });
  await shoot({
    title: 'Replacing a saved secret',
    note: 'They pressed Replace beside a secret they already saved.',
    viewportOnly: true,
    reach: () => secretRow(context, 'stripe_secret_key').getByRole('button', { name: 'Replace' }).click()
  });
  await field('stripe_secret_key').fill('sk_live_other');
  await field('stripe_secret_key').press('Enter');
  await secretRow(context, 'stripe_secret_key').locator('.w-saved').waitFor();
  const removing = await holdRequest(page, 'secret-dismiss');
  await shoot({
    title: 'Secret being removed',
    note: 'They pressed × on STRIPE_WEBHOOK_SECRET, a secret they do not need (usually well under a second).',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Remove STRIPE_WEBHOOK_SECRET from the config' }).click();
      await page.waitForTimeout(400);
    }
  });
  removing();
  await shoot({
    title: 'All secrets done',
    note: 'They removed STRIPE_WEBHOOK_SECRET and saved the other two, so the Secrets section folded and Database migrations opened.',
    reach: () => page.locator('#deploy-secrets.is-ready').waitFor()
  });
  await shoot({
    title: 'Secrets opened again',
    note: 'They opened the finished Secrets section again. STRIPE_WEBHOOK_SECRET was removed and can be put back.',
    reach: () => page.locator('#deploy-secrets .w-check-toggle').click()
  });
});

flow('a secret that cannot be saved', { ...NEW_CUSTOMER, secrets: 'fail' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Secret could not be saved',
    note: 'They pressed Save. Their AWS user may not write to Secrets Manager.',
    reach: async () => {
      await page.getByRole('button', { name: /^Save 1 secret/ }).click();
      await page.locator('.w-error-text').first().waitFor();
    }
  });
});

flow('secrets saved elsewhere', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Secrets already saved in AWS',
    note: 'They pressed "I already saved these in AWS" without saving anything here.',
    reach: () => page.getByRole('button', { name: 'I already saved these in AWS' }).click()
  });
  await shoot({
    title: 'Already saved, opened again',
    note: 'They opened the Secrets section again after saying they saved the secrets themselves.',
    viewportOnly: true,
    reach: () => page.locator('#deploy-secrets .w-check-toggle').click()
  });
});

flow('every secret removed', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Every secret removed',
    note: 'They removed all three secrets from the configuration with ×.',
    reach: async () => {
      for (const name of ['STRIPE_WEBHOOK_SECRET', 'STRIPE_SECRET_KEY', 'AUTH_SECRET']) {
        // oxlint-disable-next-line no-await-in-loop -- one after another, as a person would
        await page.getByRole('button', { name: `Remove ${name} from the config` }).click();
        // oxlint-disable-next-line no-await-in-loop
        await page.waitForTimeout(900);
      }
    }
  });
});

// ── Migrations ──────────────────────────────────────────────────────────────────────────────────────

flow('migrations', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await allowClipboard(page);
  await start();
  await toDeploy(page);
  await page.getByRole('button', { name: 'I already saved these in AWS' }).click();
  await page.waitForTimeout(600);
  await shootTip(
    context,
    { title: 'Help about database migrations', note: 'The secrets are done. They asked what database migrations are.' },
    () => info(context, 'database migrations')
  );
  await shoot({
    title: 'Migration command copied',
    note: 'They pressed Copy on the migration command.',
    viewportOnly: true,
    reach: () => page.getByRole('button', { name: 'Copy the migration command' }).click()
  });
  const answering = await holdRequest(page, 'answer');
  await shoot({
    title: 'Migration choice being applied',
    note: 'They chose "Before each deploy goes live"; the CLI is writing it into stacktape.yml (usually well under a second).',
    viewportOnly: true,
    reach: async () => {
      await choose(page, /Before each deploy goes live/);
      await page.waitForTimeout(500);
    }
  });
  answering();
  await shoot({
    title: 'Ready to deploy',
    note: 'Secrets are saved and the migration runs before each deploy goes live. Nothing is left to do.',
    reach: async () => {
      await isReady(page);
      await targetChecked(page);
    }
  });
  await shootTip(
    context,
    { title: 'Help about the price', note: 'They asked what the monthly price includes.', sizes: ['narrow', 'phone'] },
    () => info(context, 'the price')
  );
  await shoot({
    title: 'Terminal command open',
    note: 'They opened "Deploy from a terminal instead".',
    reach: () => page.getByRole('button', { name: 'Deploy from a terminal instead' }).click()
  });
  await shoot({
    title: 'Terminal command copied',
    note: 'They pressed Copy on the deploy command.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Copy the deploy command' }).click();
      await page.waitForTimeout(200);
    }
  });
  await page.getByRole('button', { name: 'Deploy from a terminal instead' }).click();
  await shoot({
    title: 'Migration section opened again',
    note: 'They opened the finished Database migrations section again.',
    reach: () => page.locator('#deploy-migrations .w-check-toggle').click()
  });
  await shoot({
    title: 'Migration right after each deploy',
    note: 'They changed the choice to "Right after each deploy".',
    reach: async () => {
      await choose(page, /Right after each deploy/);
      await page.waitForTimeout(1500);
    }
  });
  await shoot({
    title: 'Migration run by themselves',
    note: 'They changed the choice to "I run it myself".',
    reach: async () => {
      if (!(await page.locator('label.stp-ui-radio', { hasText: 'I run it myself' }).isVisible())) {
        await page.locator('#deploy-migrations .w-check-toggle').click();
      }
      await choose(page, /I run it myself/);
      await page.waitForTimeout(1500);
    }
  });
  const deploying = await holdRequest(page, 'deploy');
  await shoot({
    title: 'Deploy pressed',
    note: 'They pressed Deploy to dev. The CLI checks the stack one last time before it starts (a second or two).',
    viewportOnly: true,
    reach: async () => {
      await deployButton(page).click();
      await page.waitForTimeout(400);
    }
  });
  deploying();
});

flow('no Docker', { ...NEW_CUSTOMER, docker: false }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Migrations without Docker',
    note: 'Docker is not running on this machine, so the recommended way to run migrations is not available. They are at the migration choice.',
    reach: () => page.getByRole('button', { name: 'I already saved these in AWS' }).click()
  });
});

// ── AWS does not work ───────────────────────────────────────────────────────────────────────────────

flow('no AWS credentials', { ...NEW_CUSTOMER, aws: 'no-credentials' }, async (context) => {
  const { page, start, shoot } = context;
  await allowClipboard(page);
  await start();
  await toDeploy(page);
  await shoot({
    title: 'No AWS credentials',
    note: 'This machine has never been set up for AWS. They came from Review.'
  });
  await shoot({
    title: 'Connect AWS pressed',
    note: 'They pressed the "connect AWS" link (on a phone, the button in the bar).',
    viewportOnly: true,
    reach: async () => {
      await nextAction(page).click();
      await page.waitForTimeout(900);
    }
  });
  await shoot({
    title: 'Company sign-in chosen',
    note: 'They chose "Sign in through my company".',
    reach: () => choose(page, /Sign in through my company/)
  });
  await shootTip(
    context,
    { title: 'Help about AWS profiles', note: 'They asked what to do when the AWS profile has a name.' },
    () => info(context, 'AWS profiles')
  );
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
    note: 'They pressed Check again, but the machine still has no AWS credentials.',
    viewportOnly: true,
    reach: () => page.waitForTimeout(1200)
  });
  await shoot({
    title: 'Access key chosen',
    note: 'They chose "Use an existing AWS access key".',
    reach: () => choose(page, /Use an existing AWS access key/)
  });
  await shootTip(context, { title: 'Help about access keys', note: 'They asked where to get an access key.' }, () =>
    info(context, 'access keys')
  );
  await shoot({
    title: 'Access key typed',
    note: 'They pasted an access key ID and its secret.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('textbox', { name: 'Access key ID' }).fill('AKIAIOSFODNN7EXAMPLE');
      await page.getByRole('textbox', { name: 'Secret access key' }).fill('wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY');
    }
  });
  await shoot({
    title: 'No AWS account yet opened',
    note: 'They opened "No AWS account yet?" (the access key form is open above it).',
    reach: () => page.getByRole('button', { name: 'No AWS account yet?' }).click()
  });
  const saving = await holdRequest(page, 'aws-keys');
  await shoot({
    title: 'Access key being saved',
    note: 'They pressed Save on this machine.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Save on this machine' }).click();
      await page.waitForTimeout(300);
    }
  });
  saving();
  await shoot({
    title: 'AWS just connected',
    note: 'The access key works: it was saved as the default AWS profile and the AWS account is known. The secrets are next.',
    reach: async () => {
      await page.getByText('acme-dev').first().waitFor();
      await targetChecked(page);
    }
  });
});

flow(
  'access key that cannot be saved',
  { ...NEW_CUSTOMER, aws: 'no-credentials', awsKeys: 'fail' },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Access key could not be saved',
      note: 'They pasted an access key and pressed Save, but the CLI could not write the AWS credentials file.',
      reach: async () => {
        await choose(page, /Use an existing AWS access key/);
        await page.getByRole('textbox', { name: 'Access key ID' }).fill('AKIAIOSFODNN7EXAMPLE');
        await page.getByRole('textbox', { name: 'Secret access key' }).fill('wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY');
        await page.getByRole('button', { name: 'Save on this machine' }).click();
        await page.locator('.w-error-text').first().waitFor();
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
      title: 'Access key in the wrong form',
      note: 'They pasted only a part of the secret key and pressed Save.',
      reach: async () => {
        await choose(page, /Use an existing AWS access key/);
        await page.getByRole('textbox', { name: 'Access key ID' }).fill('AKIAIOSFODNN7EXAMPLE');
        await page.getByRole('textbox', { name: 'Secret access key' }).fill('wJalrXUtnFEMI');
        await page.getByRole('button', { name: 'Save on this machine' }).click();
        await page.getByText('Those do not look like AWS access keys').waitFor();
      }
    });
    await shoot({
      title: 'Saved access key not accepted',
      note: 'They pasted an access key with a typo and pressed Save. It was saved, but AWS does not accept it.',
      reach: async () => {
        await choose(page, /Use an existing AWS access key/);
        await page.getByRole('textbox', { name: 'Access key ID' }).fill('AKIAIOSFODNN7EXAMPLE');
        await page.getByRole('textbox', { name: 'Secret access key' }).fill('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEX');
        await page.getByRole('button', { name: 'Save on this machine' }).click();
        // The target check runs again and refuses the saved key; the form that held the keys folds.
        await page.getByText('AWS did not accept these credentials').filter({ visible: true }).first().waitFor();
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
    note: 'The AWS sign-in of the default profile has expired. Two other AWS profiles on this machine still work.'
  });
  await shoot({
    title: 'Expired session, another login opened',
    note: 'They opened "Use a different AWS login".',
    reach: () => page.getByRole('button', { name: 'Use a different AWS login' }).click()
  });
  await shoot({
    title: 'Expired session, profile list open',
    note: 'They opened the AWS account control to pick a profile that works.',
    overlay: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Use a different AWS login' }).click();
      await page.evaluate(() => window.scrollTo(0, 0));
      await accountSelect(context).click();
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

flow('expired AWS session, one profile', { ...NEW_CUSTOMER, aws: 'rejected', singleProfile: true }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'Expired AWS session with one profile',
    note: 'The AWS sign-in has expired, and this machine has only one AWS profile.'
  });
});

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
    note: "Their company's AWS rules do not let this AWS user do anything."
  });
});

// ── The stack already there ─────────────────────────────────────────────────────────────────────────

flow('stack already there', { ...NEW_CUSTOMER, target: 'updateable' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Stack already there',
    note: 'They deployed this project to dev before. This is the Deploy step as it opens.'
  });
  await shoot({
    title: 'Ready to update',
    note: 'The app is already deployed to dev, and nothing is left to do before updating it.',
    reach: () => readyToDeploy(page)
  });
});

flow('stack that appears', { ...NEW_CUSTOMER, target: 'appears' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await page.getByRole('button', { name: 'I already saved these in AWS' }).click();
  await choose(page, /I run it myself/);
  await isReady(page);
  await shoot({
    title: 'Deploy pressed, but the stack changed',
    note: 'They pressed Deploy. Meanwhile a colleague deployed the same project to dev, so nothing started: the page came back to them.',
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
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({ title, note: `${what} This is the Deploy step as it opens.`, viewportOnly: true });
    if (title !== 'Blocked by a failed first deploy') return;
    await shoot({
      title: 'Blocked, checked again',
      note: 'They pressed Check again, but the stack is still there.',
      viewportOnly: true,
      reach: async () => {
        await page.getByRole('button', { name: 'Check again' }).click();
        await page.waitForTimeout(1500);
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

// ── Other projects ──────────────────────────────────────────────────────────────────────────────────

flow('FastAPI project', { ...NEW_CUSTOMER, project: 'full-stack-fastapi' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'FastAPI project on Deploy',
    note: 'A bigger project: a FastAPI API and a React site, with many secrets and settings. Values from its .env file are already filled in. This is the Deploy step as it opens.'
  });
  await shootTip(
    context,
    { title: 'What .env on a value means', note: 'They pointed at (tapped) ".env" in a field.' },
    () => page.locator('.w-draft-tag:not(.is-action)').first()
  );
  for (const [title, about] of [
    ['Help about secrets Stacktape sets', 'secrets Stacktape sets'],
    ['Help about secrets not needed', 'secrets the deploy does not need']
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one tooltip after another
    if ((await info(context, about).count()) === 0) continue;
    // oxlint-disable-next-line no-await-in-loop
    await shootTip(context, { title, note: 'They asked what the line under the secrets means.' }, () =>
      info(context, about)
    );
  }
  await shoot({
    title: 'FastAPI notes opened',
    note: 'They opened "Worth a look": what the analysis noticed that the list does not ask about.',
    reach: () => page.getByRole('button', { name: /Worth a look/ }).click()
  });
  await shoot({
    title: 'FastAPI values saved at once',
    note: 'They pressed Save for all values that looked fine. The ones that point at their own machine are left.',
    reach: async () => {
      await page.getByRole('button', { name: /^Save \d+ / }).click();
      await page.locator('.w-secret .w-saved').first().waitFor();
      await page.waitForTimeout(6_000);
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  });
  await shoot({
    title: 'FastAPI project ready',
    note: 'Nothing is left to do: the API and the site can be deployed.',
    reach: () => readyToDeploy(page)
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
    reach: () => readyToDeploy(page)
  });
});

flow('Remix project with SQLite', { ...NEW_CUSTOMER, project: 'epic-stack' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Epic Stack on Deploy',
    note: 'A Remix app (Epic Stack) that keeps its data in a SQLite file. This is the Deploy step as it opens.'
  });
  const notes = page.getByRole('button', { name: /Worth a look/ });
  if (await notes.isVisible()) {
    await shoot({
      title: 'Epic Stack notes opened',
      note: 'They opened "Worth a look".',
      reach: () => notes.click()
    });
  }
  await shoot({
    title: 'Epic Stack ready',
    note: 'Nothing is left to do for the Remix app.',
    reach: () => readyToDeploy(page)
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
  await shoot({
    title: 'Deploy with a TypeScript configuration',
    note: 'On Review they chose TypeScript, so the file is stacktape.ts.',
    viewportOnly: true,
    reach: async () => {
      const file = page.getByRole('tab', { name: 'stacktape.yml' }).filter({ visible: true }).first();
      const typescript = page.getByRole('tab', { name: /TypeScript|TS/ }).filter({ visible: true });
      if ((await typescript.count()) === 0) await file.click();
      await typescript.first().click();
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
    await page.locator('#config-file .ws-editor-status', { hasText: 'Edited by hand' }).waitFor();
    await continueToDeploy(page);
    await targetChecked(page);
    await shoot({
      title: 'Deploy of a hand-edited configuration',
      note: 'They edited stacktape.yml by hand on Review. This is the Deploy step as it opens.'
    });
    await shoot({
      title: 'Why the region is locked',
      note: 'They edited stacktape.yml by hand, and now pointed at the disabled region control.',
      overlay: true,
      hover: true,
      reach: () => openTip(context, page.locator('.w-target-region'))
    });
    await closeTip(context);
    await shoot({
      title: 'Why a secret cannot be removed',
      note: 'They edited stacktape.yml by hand, and now pointed at the × of a secret.',
      overlay: true,
      hover: true,
      reach: () => openTip(context, secretRow(context, 'stripe_webhook_secret').locator('.w-secret-remove'))
    });
    await closeTip(context);
    await page.getByRole('button', { name: 'I already saved these in AWS' }).click();
    await page.waitForTimeout(600);
    await shoot({
      title: 'Why the migration choice is locked',
      note: 'They edited stacktape.yml by hand, and now pointed at the disabled migration choice, which still has to be made.',
      overlay: true,
      hover: true,
      reach: () => openTip(context, page.locator('#deploy-migrations .w-choices'))
    });
  },
  { sizes: SCREENS }
);

flow('price not available', { ...NEW_CUSTOMER, price: false }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await shoot({
    title: 'Price not available',
    note: 'What this configuration costs could not be worked out, so the page shows no price.',
    viewportOnly: true
  });
  await shoot({
    title: 'Ready without a price',
    note: 'Nothing is left to do, but the price is not known.',
    reach: () => readyToDeploy(page)
  });
});

flow(
  'long project name',
  { ...NEW_CUSTOMER, projectName: 'northwind-customer-portal-and-billing-platform' },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Long project name on Deploy',
      note: 'The project is called northwind-customer-portal-and-billing-platform.'
    });
    await shoot({
      title: 'Long project name ready',
      note: 'The same project, with nothing left to do and the terminal command open.',
      reach: async () => {
        await readyToDeploy(page);
        await page.getByRole('button', { name: 'Deploy from a terminal instead' }).click();
      }
    });
  }
);

flow('signed in to Stacktape', { ...NEW_CUSTOMER, account: 'signed-in' }, async (context) => {
  await context.start();
  await toDeploy(context.page);
  await context.shoot({
    title: 'Deploy when signed in to Stacktape',
    note: 'This machine is already signed in to Stacktape (someone who uses the Console). This is the Deploy step as it opens.',
    viewportOnly: true
  });
});

// ── Leaving, coming back, and errors ────────────────────────────────────────────────────────────────

flow('back to Review and again', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await page.getByRole('textbox', { name: 'Value for stripe_secret_key' }).fill('sk_test_51NxExample');
  await stageField(context).fill('staging');
  await page.waitForTimeout(800);
  await shoot({
    title: 'Back on Review from Deploy',
    note: 'They typed a secret and the stage "staging" on Deploy, then pressed Review in the steps at the top.',
    viewportOnly: true,
    reach: async () => {
      await page
        .getByRole('navigation', { name: 'Progress' })
        .getByRole('button', { name: /Review/ })
        .click();
      await page.getByRole('button', { name: 'Continue to deploy' }).waitFor();
    }
  });
  await shoot({
    title: 'Deploy again after going back',
    note: 'They came back to Deploy from Review. Before, they had typed a Stripe key (not saved yet) and the stage "staging".',
    reach: async () => {
      await continueToDeploy(page);
      await targetChecked(page);
    }
  });
  await shoot({
    title: 'Deploy after a page reload',
    note: 'They reloaded the page on the Deploy step, after typing the stage "staging".',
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
    note: 'They pressed Continue to deploy, but stacktape.yml could not be saved.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Continue to deploy' }).click();
      await page.getByText('The file could not be saved').waitFor();
    }
  });
  await write();
  await continueToDeploy(page);
  await targetChecked(page);
  const answer = await breakRequest(page, 'answer');
  await page.getByRole('button', { name: 'I already saved these in AWS' }).click();
  await shoot({
    title: 'A choice could not be applied',
    note: 'They chose when migrations run, but the CLI did not answer.',
    viewportOnly: true,
    reach: async () => {
      await choose(page, /Before each deploy goes live/);
      await page.getByText('That change could not be applied').waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  });
  await answer();
  await choose(page, /I run it myself/);
  await isReady(page);
  const deploy = await breakRequest(page, 'deploy');
  await shoot({
    title: 'Deploy could not be started',
    note: 'They pressed Deploy, but the CLI did not answer.',
    viewportOnly: true,
    reach: async () => {
      await deployButton(page).click();
      await page.getByText('The deploy could not be started').waitFor();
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
    note: 'They pressed Ctrl+C in the terminal (or it closed) while the Deploy step was open in the browser.',
    reach: async () => {
      await wizard.stop();
      await page.getByText('Lost the connection to stacktape init').waitFor({ timeout: 10_000 });
    }
  });
});
