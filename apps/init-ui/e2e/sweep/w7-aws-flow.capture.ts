import type { WizardScenario } from '../fixtures';
import { journey } from './shoot';
import { choose, closeTip, openTip, targetChecked, toDeploy } from './deploy-walk';

/** The AWS step of the Deploy screen for each kind of person: nothing on the machine, an expired sign-in, a connected account, working credentials. */
const { flow } = journey('w7-aws-flow');

const NEW_CUSTOMER: WizardScenario = {
  project: 'saas-starter',
  account: 'signed-out',
  agents: ['claude-code'],
  gitHost: 'github'
};

flow('nothing on this computer', { ...NEW_CUSTOMER, aws: 'no-credentials', awsBrowser: 'held' }, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await shoot({
    title: 'Start screen without AWS credentials',
    note: 'There is no AWS login on this computer. This is the first screen of stacktape init.',
    reach: () => page.getByRole('button', { name: 'Analyze my project' }).waitFor()
  });
  await toDeploy(page);
  await shoot({
    title: 'Three ways to sign in, none chosen',
    note: 'They reached the Deploy step. Nothing is chosen yet.'
  });
  await shoot({
    title: 'Browser sign-in chosen',
    note: 'They chose to sign in with their browser.',
    reach: () => choose(page, /Sign in with your browser/)
  });
  await shoot({
    title: 'Browser sign-in waiting',
    note: "They pressed Sign in to AWS. AWS's sign-in page opened in another tab and waits for them there.",
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
      await page.getByRole('link', { name: /Open sign-in page again/ }).waitFor();
    }
  });
  await page.locator('#deploy-aws').getByRole('button', { name: 'Cancel' }).click();
  await shoot({
    title: 'Company sign-in chosen',
    note: 'They cancelled the browser sign-in and chose to sign in through their company.',
    reach: () => choose(page, /Through my company/)
  });
  await shoot({
    title: 'Access key chosen',
    note: 'They chose to paste an access key.',
    reach: () => choose(page, /With an access key/)
  });
  await shoot({
    title: 'No AWS account yet opened',
    note: 'They opened "No AWS account yet?".',
    reach: () => page.getByRole('button', { name: 'No AWS account yet?' }).click()
  });
});

for (const [awsBrowser, title, note] of [
  ['denied', 'Browser sign-in denied', "They pressed Sign in to AWS and denied the sign-in on AWS's page."],
  [
    'permission',
    'Browser sign-in without the permission',
    'They pressed Sign in to AWS and signed in as an IAM user that may not sign in to developer tools.'
  ],
  ['timeout', 'Browser sign-in timed out', 'They pressed Sign in to AWS and did not finish signing in in time.']
] as const) {
  flow(title, { ...NEW_CUSTOMER, aws: 'no-credentials', awsBrowser }, async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await choose(page, /Sign in with your browser/);
    await shoot({
      title,
      note,
      viewportOnly: true,
      reach: async () => {
        await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
        await page.locator('#deploy-aws').getByRole('alert').waitFor({ timeout: 10_000 });
      }
    });
  });
}

flow(
  'browser on another computer',
  { ...NEW_CUSTOMER, aws: 'no-credentials', awsBrowser: 'cross-device' },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await choose(page, /Sign in with your browser/);
    await shoot({
      title: 'Browser sign-in asks for the code',
      note: "The CLI runs over SSH, so the browser is on another computer. They pressed Sign in to AWS; AWS's page shows a code to paste here.",
      viewportOnly: true,
      reach: async () => {
        await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
        await page.getByRole('textbox', { name: 'Paste the code the AWS page shows' }).waitFor();
      }
    });
  }
);

flow('company sign-in', { ...NEW_CUSTOMER, aws: 'no-credentials', awsSso: 'held' }, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await toDeploy(page);
  await choose(page, /Through my company/);
  await shoot({
    title: 'Company start URL typed',
    note: 'They chose to sign in through their company and typed its SSO start URL.',
    viewportOnly: true,
    reach: () => page.getByRole('textbox', { name: 'SSO start URL' }).fill('https://acme.awsapps.com/start')
  });
  await shoot({
    title: 'Company sign-in waiting',
    note: "They pressed Sign in to AWS. Their company's sign-in page opened in another tab and waits for them there.",
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Sign in to AWS', exact: true }).click();
      await page.getByText('WDJB-MJHT').waitFor();
    }
  });
  wizard.release('aws-sso');
  await shoot({
    title: 'Company account and role chosen',
    note: 'They approved the sign-in and chose the account Acme production; AdministratorAccess is preselected.',
    viewportOnly: true,
    reach: async () => {
      await page.getByText('Choose an account', { exact: true }).click();
      await page.getByRole('option', { name: /Acme production/ }).click();
      await page.locator('.w-path-body').getByText('AdministratorAccess').waitFor();
    }
  });
});

flow(
  'expired company session',
  { ...NEW_CUSTOMER, aws: 'rejected', profileKind: 'sso', singleProfile: true },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Expired company session',
      note: 'Their company sign-in (profile default) expired. This is the Deploy step as it opens.',
      reach: () => page.getByText("Opens your company's sign-in page.").waitFor()
    });
    await shoot({
      title: 'Other ways after an expired session',
      note: 'They opened "Use another AWS account".',
      reach: () => page.getByRole('button', { name: 'Use another AWS account' }).click()
    });
  }
);

flow(
  'expired browser sign-in',
  { ...NEW_CUSTOMER, aws: 'rejected', profileKind: 'login', singleProfile: true },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Expired browser sign-in',
      note: 'Their browser sign-in (profile default) ended. This is the Deploy step as it opens.',
      reach: () => page.getByText("Opens AWS's sign-in page.", { exact: false }).first().waitFor()
    });
  }
);

flow('working AWS credentials', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await start();
  await toDeploy(page);
  await targetChecked(page);
  await shoot({
    title: 'Use another account opened',
    note: 'AWS works on this computer. They pressed "Use another account" under the AWS account.',
    reach: () => page.getByRole('button', { name: 'Use another account' }).click()
  });
});

flow(
  'one connected account',
  { ...NEW_CUSTOMER, account: 'signed-in', aws: 'no-credentials', connectedAccounts: ['acme-production'] },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Connected account, no AWS sign-in here',
      note: 'They are signed in to Stacktape; their organization connected AWS account acme-production with Stacktape-managed access. There is no AWS login on this computer.',
      reach: async () => {
        await page.getByText('acme-production').first().waitFor();
        await targetChecked(page);
      }
    });
    const mark = page
      .getByRole('button', { name: 'About the AWS account', exact: true })
      .filter({ visible: true })
      .first();
    await shoot({
      title: 'Connected account explained',
      note: 'They opened the help mark of the AWS account.',
      overlay: true,
      hover: true,
      reach: () => openTip(context, mark)
    });
    await closeTip(context);
  }
);

flow(
  'several connected accounts',
  {
    ...NEW_CUSTOMER,
    account: 'signed-in',
    aws: 'no-credentials',
    connectedAccounts: ['acme-production', 'acme-staging']
  },
  async (context) => {
    const { page, start, shoot } = context;
    await start();
    await toDeploy(page);
    await shoot({
      title: 'Several connected accounts, none chosen',
      note: 'They are signed in to Stacktape; two AWS accounts are connected with Stacktape-managed access. There is no AWS login on this computer.',
      reach: () => page.locator('#deploy-aws').getByText('Choose an account', { exact: true }).waitFor()
    });
    await shoot({
      title: 'Connected accounts listed',
      note: 'They opened the AWS account list.',
      overlay: true,
      reach: async () => {
        await page.locator('#deploy-aws').getByText('Choose an account', { exact: true }).click();
        await page.getByRole('option').first().waitFor();
      }
    });
    await shoot({
      title: 'Connected account chosen',
      note: 'They chose acme-staging.',
      reach: async () => {
        await page.getByRole('option', { name: /acme-staging/ }).click();
        await page.getByText('acme-staging').first().waitFor();
        await targetChecked(page);
      }
    });
  }
);
