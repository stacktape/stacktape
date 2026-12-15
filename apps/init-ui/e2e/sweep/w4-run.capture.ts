import type { Page } from '@playwright/test';
import type { ScriptedWizard, WizardScenario } from '../fixtures';
import type { Size } from './output';
import { journey, type FlowContext } from './shoot';
import {
  allowClipboard,
  closeTip,
  continueToDeploy,
  deployFromStart,
  holdRequest,
  openTip,
  pressDeploy,
  readyToDeploy,
  targetChecked,
  toDeploy
} from './deploy-walk';

const { flow } = journey('w4-run');

const SCREENS: readonly Size[] = ['desktop', 'narrow'];

/** The customer the sweep judges for: a Next.js app, Claude Code on the machine, no Stacktape account. */
const NEW_CUSTOMER: WizardScenario = {
  project: 'saas-starter',
  account: 'signed-out',
  agents: ['claude-code'],
  gitHost: 'github'
};

const SPED_UP = '(Times shown are sped up for the picture.)';

const progress = (page: Page) => page.getByRole('complementary', { name: 'Deploy progress' });
const info = ({ page }: FlowContext, about: string) =>
  page
    .getByRole('button', { name: `About ${about}`, exact: true })
    .filter({ visible: true })
    .first();
const consoleRow = (page: Page) => page.getByRole('region', { name: 'Stacktape Console' });

/** The deploy has nothing more to report until it is released: the page's counts stopped moving. */
const heldStill = async (page: Page) => {
  const counts = () => page.locator('.r-phase-meta, .w-run-op').allInnerTexts();
  let before = '';
  let still = 0;
  /* oxlint-disable no-await-in-loop -- polling */
  for (let tries = 0; tries < 120 && still < 6; tries += 1) {
    const now = (await counts()).join('|');
    still = now === before ? still + 1 : 0;
    before = now;
    await page.waitForTimeout(400);
  }
  /* oxlint-enable no-await-in-loop */
};

/** Brings the deploy log into view: on a phone it is below the picture of the app. */
const showLog = (page: Page) =>
  page
    .locator('.r-log-lines')
    .first()
    .evaluate((element) => element.scrollIntoView({ block: 'center' }));

const openDelete = async (page: Page) => {
  await page.getByRole('button', { name: /^Delete (command|steps)$/ }).click();
  await page.waitForTimeout(500);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
};

const waitForLive = (page: Page) => page.getByRole('region', { name: 'Live' }).waitFor({ timeout: 60_000 });

const waitForFailed = (page: Page) => page.locator('.r-failed').waitFor({ timeout: 60_000 });

/** The deploy fails, the agent changes the file, and the next deploy fails again: twice. */
const letTwoRepairsFail = async (page: Page, wizard: ScriptedWizard) => {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one attempt after another
    await page.getByRole('heading', { name: 'Checking why it failed' }).waitFor({ timeout: 30_000 });
    wizard.release('repair');
    // oxlint-disable-next-line no-await-in-loop
    await page.waitForTimeout(1500);
  }
};

const shootTip = async (context: FlowContext, title: string, note: string, about: string) => {
  await context.shoot({ title, note, overlay: true, hover: true, reach: () => openTip(context, info(context, about)) });
  await closeTip(context);
};

// ── Deploying ───────────────────────────────────────────────────────────────────────────────────────

flow(
  'deploying',
  {
    ...NEW_CUSTOMER,
    deploy: 'held',
    deployPace: 'paced',
    deployHolds: ['starting', 'preparing', 'building', 'uploading', 'stack', 'creating', 'finishing']
  },
  async (context) => {
    const { page, start, shoot } = context;
    await allowClipboard(page);
    const wizard = await start();
    await deployFromStart(page);
    const phase = (id: string) => page.locator(`[data-deploy-phase="${id}"]`).waitFor({ timeout: 20_000 });

    await shoot({
      title: 'Deploy just started',
      note: 'They pressed Deploy to dev a moment ago.',
      reach: () => page.getByRole('heading', { name: 'Deploying to dev' }).waitFor()
    });
    wizard.release('deploy');
    await shoot({
      title: 'Getting ready',
      note: 'A few seconds into the first deploy.',
      reach: () => phase('INITIALIZE')
    });
    wizard.release('deploy');
    await shoot({
      title: 'Building the app',
      note: 'The Next.js app is being built on their machine.',
      reach: async () => {
        await phase('BUILD_AND_PACKAGE');
        await page.getByText('Linting and checking validity').first().waitFor({ timeout: 20_000 });
      }
    });
    await shoot({
      title: 'Building, log open',
      note: 'They opened the Log tab while the app is being built.',
      reach: () => progress(page).getByRole('tab', { name: /^Log/ }).click()
    });
    await progress(page).getByRole('tab', { name: 'Steps' }).click();
    wizard.release('deploy');
    await shoot({
      title: 'Uploading',
      note: 'The build is done and is being uploaded to their AWS account.',
      reach: () => phase('UPLOAD')
    });
    wizard.release('deploy');
    await shoot({
      title: 'Waiting for CloudFormation',
      note: 'The upload is done; AWS has not reported its first resources yet.',
      reach: () => phase('DEPLOY')
    });
    wizard.release('deploy');
    await shoot({
      title: 'Creating AWS resources',
      note: `About half of the AWS resources are created. ${SPED_UP}`,
      reach: async () => {
        await page.waitForTimeout(3000);
        await heldStill(page);
      }
    });
    wizard.release('deploy');
    await shoot({
      title: 'Waiting on the database',
      note: `Everything else is done or waits for the database, which takes AWS 8 to 10 minutes. This is what they look at longest. ${SPED_UP}`,
      reach: async () => {
        await page.getByText('59 of 63').first().waitFor({ timeout: 40_000 });
        await heldStill(page);
      }
    });
    await shoot({
      title: 'A part of the app opened',
      note: 'While the database is created, they opened "Shared resources" in the steps to see what AWS created there.',
      reach: () => progress(page).getByRole('region', { name: 'Shared resources' }).locator('.r-group-head').click()
    });
    await progress(page).getByRole('region', { name: 'Shared resources' }).locator('.r-group-head').click();
    await shoot({
      title: 'A finished step opened',
      note: 'They opened the finished step "Building your code".',
      reach: () => progress(page).locator('[data-phase="BUILD_AND_PACKAGE"] .r-phase-head').click()
    });
    await progress(page).locator('[data-phase="BUILD_AND_PACKAGE"] .r-phase-head').click();
    await shoot({
      title: 'A part pointed at on the diagram',
      note: 'They pointed at the database in the diagram while it is being created.',
      overlay: true,
      hover: true,
      sizes: SCREENS,
      reach: async () => {
        await page.locator('[data-iso-kind="node"][data-iso-id="mainDatabase"]').first().hover({ force: true });
        await page.waitForTimeout(600);
      }
    });
    await shoot({
      title: 'Deploy log',
      note: 'They opened the Log tab while the database is created.',
      viewportOnly: true,
      reach: async () => {
        await progress(page).getByRole('tab', { name: /^Log/ }).click();
        await page.waitForTimeout(600);
        await showLog(page);
      }
    });
    await shoot({
      title: 'Deploy log, warnings button unavailable',
      note: 'They pointed at "Warnings 0" in the log.',
      overlay: true,
      hover: true,
      sizes: ['desktop'],
      reach: () =>
        progress(page)
          .getByRole('tab', { name: /^Warnings/ })
          .hover({ force: true })
    });
    await shoot({
      title: 'Deploy log scrolled up',
      note: 'They scrolled up in the log to read the beginning; the deploy goes on.',
      viewportOnly: true,
      reach: async () => {
        await page.locator('.r-log-lines').evaluate((element) => element.scrollTo({ top: 0 }));
        await showLog(page);
        await page.waitForTimeout(300);
      }
    });
    await shoot({
      title: 'Deploy log, a step folded',
      note: 'They folded the first steps of the log.',
      viewportOnly: true,
      reach: async () => {
        await page.locator('.r-section').nth(0).click();
        await page.locator('.r-section').nth(1).click();
      }
    });
    await shoot({
      title: 'Deploy log searched',
      note: 'They typed "database" into the log search.',
      viewportOnly: true,
      reach: () => page.getByRole('searchbox', { name: 'Search deploy log' }).fill('database')
    });
    await shoot({
      title: 'Deploy log searched, nothing found',
      note: 'They searched the log for "timeout", which is not in it.',
      viewportOnly: true,
      reach: () => page.getByRole('searchbox', { name: 'Search deploy log' }).fill('timeout')
    });
    await page.getByRole('searchbox', { name: 'Search deploy log' }).fill('');
    await shoot({
      title: 'Deploy log copied',
      note: 'They pressed Copy in the log.',
      viewportOnly: true,
      reach: () => page.locator('.r-log-copy').click()
    });
    await shoot({
      title: 'Waiting, 22 minutes in',
      note: 'The deploy takes longer than the usual 10 to 15 minutes: 22 minutes have passed.',
      viewportOnly: true,
      reach: async () => {
        await progress(page).getByRole('tab', { name: 'Steps' }).click();
        await page.evaluate(() => {
          const now = Date.now.bind(Date);
          Date.now = () => now() + 22 * 60_000;
        });
        await page.waitForTimeout(1500);
      }
    });
    await shoot({
      title: 'Page reloaded while deploying',
      note: 'They reloaded the page (or opened it again after closing the tab) while the database is being created.',
      viewportOnly: true,
      reach: async () => {
        await page.reload();
        await page.getByRole('heading', { name: 'Deploying to dev' }).waitFor();
        await page.waitForTimeout(1500);
      }
    });
    wizard.release('deploy');
    await shoot({
      title: 'Finishing up',
      note: `All AWS resources exist; the deploy is doing its last few things. ${SPED_UP}`,
      viewportOnly: true,
      reach: () => phase('POST_DEPLOY')
    });
    wizard.release('deploy');
    await shoot({
      title: 'Live',
      note: `The first deploy just worked; this page replaced the progress by itself. They are not signed in to Stacktape and never made an account. ${SPED_UP}`,
      reach: () => waitForLive(page)
    });
  }
);

flow(
  'deploying with warnings',
  { ...NEW_CUSTOMER, deployWarnings: true, deployHolds: ['stack'] },
  async ({ page, start, shoot }) => {
    await start();
    await deployFromStart(page);
    await shoot({
      title: 'Deploying with warnings',
      note: 'The deploy has logged two warnings so far.',
      viewportOnly: true,
      reach: () => page.getByText('2 warnings').first().waitFor({ timeout: 20_000 })
    });
    await shoot({
      title: 'Only the warnings in the log',
      note: 'They opened the log and pressed "Warnings 2".',
      viewportOnly: true,
      reach: async () => {
        await progress(page).getByRole('tab', { name: /^Log/ }).click();
        await progress(page)
          .getByRole('tab', { name: /^Warnings/ })
          .click();
        await showLog(page);
      }
    });
  }
);

flow(
  'deploying a FastAPI project',
  { ...NEW_CUSTOMER, project: 'full-stack-fastapi', deployPace: 'paced', deployHolds: ['building', 'creating'] },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await deployFromStart(page);
    await shoot({
      title: 'Building the FastAPI project',
      note: 'A project with an API in a container and a React site. The API image is being built with Docker.',
      reach: () => page.getByText('pnpm install --frozen-lockfile').first().waitFor({ timeout: 60_000 })
    });
    wizard.release('deploy');
    await shoot({
      title: 'Creating the FastAPI project',
      note: `The same project with about half of its AWS resources created. ${SPED_UP}`,
      reach: async () => {
        await page.locator('[data-deploy-phase="DEPLOY"]').waitFor({ timeout: 60_000 });
        await page.waitForTimeout(3000);
        await heldStill(page);
      }
    });
  }
);

flow(
  'updating',
  { ...NEW_CUSTOMER, target: 'updateable', deployPace: 'paced', deployHolds: ['creating'] },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await deployFromStart(page);
    await shoot({
      title: 'Updating a running app',
      note: 'The app was deployed to dev before; this deploy updates it.',
      reach: async () => {
        await page.locator('[data-deploy-phase="DEPLOY"]').waitFor({ timeout: 60_000 });
        await page.waitForTimeout(3000);
        await heldStill(page);
      }
    });
    wizard.release('deploy');
    await shoot({
      title: 'Live after an update',
      note: `The update of an app that was already live has worked. ${SPED_UP}`,
      viewportOnly: true,
      reach: () => waitForLive(page)
    });
  }
);

flow(
  'long project name',
  { ...NEW_CUSTOMER, projectName: 'northwind-customer-portal-and-billing-platform', deploy: 'held' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await deployFromStart(page);
    await shoot({
      title: 'Deploying a project with a long name',
      note: 'The project is called northwind-customer-portal-and-billing-platform.',
      viewportOnly: true,
      reach: async () => {
        await page.locator('[data-deploy-phase="DEPLOY"]').waitFor({ timeout: 30_000 });
        await heldStill(page);
      }
    });
    wizard.release('deploy');
    await shoot({
      title: 'Live with a long project name',
      note: `The project called northwind-customer-portal-and-billing-platform is live. ${SPED_UP}`,
      reach: () => waitForLive(page)
    });
  }
);

flow('the CLI stops while deploying', { ...NEW_CUSTOMER, deploy: 'held' }, async ({ page, start, shoot }) => {
  const wizard = await start();
  await deployFromStart(page);
  await page.locator('[data-deploy-phase="DEPLOY"]').waitFor({ timeout: 30_000 });
  await heldStill(page);
  await shoot({
    title: 'Terminal stopped while deploying',
    note: 'They pressed Ctrl+C in the terminal while AWS was creating the database, which stops the deploy.',
    reach: async () => {
      await wizard.stop();
      await page.getByRole('heading', { name: 'stacktape init stopped' }).waitFor({ timeout: 20_000 });
    }
  });
});

flow(
  'the CLI stops while building',
  { ...NEW_CUSTOMER, deployPace: 'paced', deployHolds: ['building'] },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await deployFromStart(page);
    await page.getByText('Linting and checking validity').first().waitFor({ timeout: 20_000 });
    await shoot({
      title: 'Terminal stopped while building',
      note: 'They pressed Ctrl+C in the terminal while the app was being built, before AWS had started on it.',
      reach: async () => {
        await wizard.stop();
        await page.getByRole('heading', { name: 'stacktape init stopped' }).waitFor({ timeout: 20_000 });
      }
    });
  }
);

// ── Failed ──────────────────────────────────────────────────────────────────────────────────────────

flow('failing', { ...NEW_CUSTOMER, deploy: 'fail' }, async (context) => {
  const { page, start, shoot } = context;
  await allowClipboard(page);
  await start();
  await deployFromStart(page);
  await shoot({
    title: 'Deploy failed',
    note: 'The first deploy failed: the app looks for its database on localhost, which is not there on AWS. This page replaced the progress by itself.',
    reach: () => waitForFailed(page)
  });
  await shoot({
    title: 'Full error opened',
    note: 'They opened "Full error".',
    reach: () => page.getByRole('button', { name: 'Full error' }).click()
  });
  await page.getByRole('button', { name: 'Full error' }).click();
  await shoot({
    title: 'Failed deploy log opened',
    note: 'They opened "Deploy log" on the failed deploy.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Deploy log', exact: true }).click();
      await page.waitForTimeout(600);
      await showLog(page);
    }
  });
  await shoot({
    title: 'Only the errors in the log',
    note: 'They pressed "Errors" in the log of the failed deploy.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('tab', { name: /^Errors/ }).click();
      await page.waitForTimeout(400);
      await showLog(page);
    }
  });
  await shoot({
    title: 'Steps of the failed deploy',
    note: 'They switched from the log to the steps of the failed deploy.',
    reach: () => page.getByRole('tab', { name: 'Steps' }).click()
  });
  const again = await holdRequest(page, 'deploy');
  await shoot({
    title: 'Deploy again pressed',
    note: 'They changed their code and pressed Deploy again.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Deploy again' }).click();
      await page.waitForTimeout(400);
    }
  });
  again();
  await page
    .locator('.w-run')
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await waitForFailed(page);
  await shoot({
    title: 'Failed again',
    note: 'They pressed Deploy again without fixing the cause, and it failed the same way.',
    viewportOnly: true
  });
  await shoot({
    title: 'Back at the file after a failure',
    note: 'On the failed deploy they pressed "Edit stacktape.yml".',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: /^Edit stacktape\.yml/ }).click();
      await page.getByRole('button', { name: 'Save and continue' }).waitFor();
      await page.waitForTimeout(1200);
    }
  });
  await shoot({
    title: 'Deploy step after a failed deploy',
    note: 'After the failed deploy they looked at the file and pressed Save and continue.',
    reach: async () => {
      await continueToDeploy(page);
      await targetChecked(page);
    }
  });
});

flow('the CLI stops after a failure', { ...NEW_CUSTOMER, deploy: 'fail', account: 'signed-in' }, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await toDeploy(page);
  await page.getByRole('textbox', { name: 'Stage' }).fill('production');
  await page.waitForTimeout(1200);
  await readyToDeploy(page);
  await pressDeploy(page);
  await waitForFailed(page);
  await shoot({
    title: 'Terminal stopped after a failure',
    note: 'A first deploy to production failed. Then they pressed Ctrl+C in the terminal.',
    viewportOnly: true,
    reach: async () => {
      await wizard.stop();
      await page.getByText('Run this in your project folder to deploy again:').waitFor({ timeout: 20_000 });
    }
  });
});

flow('failed update', { ...NEW_CUSTOMER, deploy: 'fail', target: 'updateable' }, async ({ page, start, shoot }) => {
  await start();
  await deployFromStart(page);
  await shoot({
    title: 'Update failed',
    note: 'An app that was already live was being updated, and the new version did not start.',
    reach: () => waitForFailed(page)
  });
});

for (const [title, note, scenario] of [
  [
    'Build failed',
    'The first deploy stopped while building the app, because of a type error in their code. AWS had not started creating the app.',
    {
      failsWhileBuilding: true,
      deployError:
        "Failed to build Next.js project app.\n\n./app/dashboard/page.tsx:42:17\nType error: Property 'plan' does not exist on type 'Team'.\n\nCommand `next build` exited with code 1."
    }
  ],
  [
    'Docker not running',
    'The first deploy stopped while building, because Docker is not running on their machine. AWS had not started creating the app.',
    {
      project: 'go-clean-template',
      failsWhileBuilding: true,
      deployError:
        'Failed to build Docker image for app.\n\nCannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'
    }
  ],
  [
    'Failed on missing AWS permissions',
    'Their AWS user may not create what the app needs.',
    {
      deployError:
        'Stack action create failed.\n\n1. MainDatabaseDbInstance (in mainDatabase)\n   User: arn:aws:iam::481516234200:user/dev is not authorized to perform: rds:CreateDBInstance on resource: arn:aws:rds:eu-west-1:481516234200:db:saas-starter-dev because no identity-based policy allows the rds:CreateDBInstance action'
    }
  ],
  [
    'Failed on an AWS limit',
    'Their AWS account already has as many VPCs as AWS allows.',
    {
      deployError:
        'Stack action create failed.\n\n1. Vpc\n   The maximum number of VPCs has been reached. (Service: Ec2, Status Code: 400)'
    }
  ],
  [
    'Failed health check',
    'The API started on AWS but never answered on the expected port.',
    {
      project: 'full-stack-fastapi',
      deployError:
        'Stack action create failed.\n\n1. backend\n   Service backend failed to start\n\n   (service backend) (task 4f2a) failed ELB health checks in (target-group backend)'
    }
  ],
  [
    'Failed on memory',
    'The API used more memory than it was given.',
    {
      project: 'full-stack-fastapi',
      deployError:
        'Stack action create failed.\n\n1. backend\n   Service backend failed to start\n\n   OutOfMemoryError: Container killed due to memory usage'
    }
  ],
  [
    'Failed on a missing package',
    'The start command of their Remix app loads a package that was not deployed.',
    {
      project: 'epic-stack',
      deployError:
        "Stack action create failed.\n\n1. app\n   Service app failed to start\n\n   Exited with code 1 (Essential container in task exited)\n\n   Last logs before exit:\n     12:00:01 Error: Cannot find module 'litefs-js'\n     12:00:01 Require stack: /app/server-build/index.js"
    }
  ],
  [
    'AWS session expired while deploying',
    'Their AWS sign-in expired in the middle of the deploy.',
    { deployError: 'ExpiredToken: The security token included in the request is expired' }
  ],
  [
    'Migration after the deploy failed',
    'The app deployed and is running, but the database migration that runs right after the deploy failed. Nothing was rolled back.',
    {
      failsAfterDeploy: true,
      deployError:
        'The deployment finished, but the afterDeploy hook migrate failed.\nCommand `npx drizzle-kit migrate` exited with code 1: relation "users" already exists'
    }
  ],
  [
    'Failed on a database that is not connected',
    'A worker in their project looks for its database on localhost, and the file does not connect the two.',
    {
      deployError:
        'Stack action create failed.\n\n1. worker\n   Service worker failed to start\n\n   Exited with code 1 (Essential container in task exited)\n\n   Last logs before exit:\n     12:00:01 Error: connect ECONNREFUSED 127.0.0.1:5432'
    }
  ],
  [
    'Failed for an unknown reason',
    'The deploy failed with an error the wizard has no explanation for.',
    {
      deployError:
        'Stack action create failed.\n\n1. AppCloudfrontDistribution (in app)\n   Resource handler returned message: "Internal error reported from downstream service during operation \'AWS::CloudFront::Distribution\'." (RequestToken: 1d0b3c52-92f4-7b0e-5d0e-0c8e3f0c2b1a, HandlerErrorCode: InternalFailure)'
    }
  ],
  [
    'Failed without a reason',
    'The deploy stopped and the CLI did not say why.',
    { deployError: 'The deploy stopped without an error message. Check the deploy log below.' }
  ]
] as Array<[string, string, Partial<WizardScenario>]>) {
  flow(title, { ...NEW_CUSTOMER, deploy: 'fail', ...scenario }, async ({ page, start, shoot }) => {
    await start();
    await deployFromStart(page);
    await shoot({ title, note, reach: () => waitForFailed(page) });
  });
}

flow('repaired', { ...NEW_CUSTOMER, deploy: 'fail', repair: 'fixed' }, async ({ page, start, shoot }) => {
  const wizard = await start();
  await deployFromStart(page);
  await shoot({
    title: 'Agent looking into the failure',
    note: 'The first attempt failed. Claude Code, which they picked on the first screen, is reading their code again to find out why (a minute or two).',
    reach: () => page.getByRole('heading', { name: 'Checking why it failed' }).waitFor({ timeout: 30_000 })
  });
  wizard.release('repair');
  await shoot({
    title: 'Live after a repair',
    note: `The first attempt failed, Claude Code changed the configuration, and the second attempt worked. ${SPED_UP}`,
    viewportOnly: true,
    reach: () => waitForLive(page)
  });
});

flow(
  'repaired, deploying again',
  { ...NEW_CUSTOMER, deploy: 'fail', repair: 'fixed', deployPace: 'paced', deployHolds: ['starting'] },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await deployFromStart(page);
    await page.getByRole('heading', { name: 'Deploying to dev' }).waitFor();
    wizard.release('deploy');
    await page.getByRole('heading', { name: 'Checking why it failed' }).waitFor({ timeout: 90_000 });
    wizard.release('repair');
    await shoot({
      title: 'Deploying again after a repair',
      note: 'Claude Code changed the configuration after the first attempt failed, and the deploy started again.',
      viewportOnly: true,
      moving: true,
      reach: async () => {
        await page.getByRole('heading', { name: 'Deploying to dev' }).waitFor({ timeout: 20_000 });
        await page.waitForTimeout(2500);
      }
    });
  }
);

flow('the CLI stops during a repair', { ...NEW_CUSTOMER, deploy: 'fail', repair: 'fixed' }, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await deployFromStart(page);
  await page.getByRole('heading', { name: 'Checking why it failed' }).waitFor({ timeout: 30_000 });
  await shoot({
    title: 'Terminal stopped during a repair',
    note: 'The first attempt failed and Claude Code was reading their code, when they pressed Ctrl+C in the terminal.',
    reach: async () => {
      await wizard.stop();
      await waitForFailed(page);
    }
  });
});

flow(
  'a repair that costs more',
  { ...NEW_CUSTOMER, deploy: 'fail', repair: 'costs-more' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await deployFromStart(page);
    await page.getByRole('heading', { name: 'Checking why it failed' }).waitFor({ timeout: 30_000 });
    wizard.release('repair');
    await shoot({
      title: 'Failed, a fix waits for a click',
      note: 'The deploy failed. Claude Code found a fix, which makes the app more expensive, so it waits for them.',
      reach: () => waitForFailed(page)
    });
  }
);

flow('nothing to repair', { ...NEW_CUSTOMER, deploy: 'fail', repair: 'nothing' }, async ({ page, start, shoot }) => {
  const wizard = await start();
  await deployFromStart(page);
  await page.getByRole('heading', { name: 'Checking why it failed' }).waitFor({ timeout: 30_000 });
  wizard.release('repair');
  await shoot({
    title: 'Failed, agent found nothing to change',
    note: 'The deploy failed. Claude Code read the code again and found nothing in the configuration to change.',
    reach: () => waitForFailed(page)
  });
});

flow(
  'repairs that do not help',
  { ...NEW_CUSTOMER, deploy: 'fail', repair: 'fails-again' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await deployFromStart(page);
    await letTwoRepairsFail(page, wizard);
    await shoot({
      title: 'Failed after repairs',
      note: 'The deploy failed three times. In between, Claude Code changed the configuration twice.',
      reach: () => waitForFailed(page)
    });
  }
);

flow(
  'failed update left in place',
  { ...NEW_CUSTOMER, deploy: 'fail', repair: 'nothing', target: 'updateable' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await deployFromStart(page);
    await page.getByRole('heading', { name: 'Checking why it failed' }).waitFor({ timeout: 30_000 });
    wizard.release('repair');
    await shoot({
      title: 'Failed update, agent found nothing',
      note: 'An update of a running app failed, and Claude Code found nothing to change.',
      viewportOnly: true,
      reach: () => waitForFailed(page)
    });
  }
);

flow(
  'failed update with its progress kept',
  { ...NEW_CUSTOMER, deploy: 'fail', repair: 'fails-again', target: 'updateable' },
  async ({ page, start, shoot }) => {
    const wizard = await start();
    await deployFromStart(page);
    await letTwoRepairsFail(page, wizard);
    await shoot({
      title: 'Failed update, progress kept',
      note: 'An update failed, Claude Code changed the configuration and tried again, and that failed too. What the last attempt created stays on AWS.',
      reach: () => waitForFailed(page)
    });
  }
);

// ── Live ────────────────────────────────────────────────────────────────────────────────────────────

flow('live, details', NEW_CUSTOMER, async (context) => {
  const { page, start, shoot } = context;
  await allowClipboard(page);
  await start();
  await deployFromStart(page);
  await waitForLive(page);
  await shootTip(
    context,
    'Live, help about the price',
    'They asked what the estimated price includes.',
    'the estimated cost'
  );
  await shoot({
    title: 'Address copied',
    note: 'They pressed Copy beside the address of their app.',
    viewportOnly: true,
    reach: () => page.getByRole('button', { name: /^Copy app address/ }).click()
  });
  await shoot({
    title: 'Deploy details opened',
    note: 'They pressed "View steps and log" under the live app.',
    reach: () => page.getByRole('button', { name: 'View steps and log' }).click()
  });
  await shoot({
    title: 'Deploy details, log',
    note: 'They switched the deploy details to the log.',
    viewportOnly: true,
    reach: () => page.locator('#deploy-details').getByRole('tab', { name: /^Log/ }).click()
  });
  await page.getByRole('button', { name: 'View steps and log' }).click();
  await shootTip(
    context,
    'Help about the Stacktape Console',
    'They asked what connecting to the Stacktape Console does.',
    'the Stacktape Console'
  );
  await shootTip(
    context,
    'Help about adding Stacktape to Claude Code',
    'They asked what adding Stacktape to Claude Code does.',
    'adding Stacktape to Claude Code'
  );
  await shoot({
    title: 'Delete command opened',
    note: 'They opened "Delete command" at the end of the page.',
    viewportOnly: true,
    reach: () => openDelete(page)
  });
});

flow('live, coding agent', { ...NEW_CUSTOMER, agentSetup: 'held' }, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await deployFromStart(page);
  await waitForLive(page);
  const row = page.getByRole('region', { name: 'Add Stacktape to Claude Code' });
  await shoot({
    title: 'Adding Stacktape to Claude Code',
    note: 'They pressed "Add to Claude Code".',
    viewportOnly: true,
    reach: async () => {
      await row.getByRole('button', { name: 'Add to Claude Code' }).click();
      await page.waitForTimeout(600);
    }
  });
  wizard.release('agent');
  await shoot({
    title: 'Stacktape added to Claude Code',
    note: 'Claude Code now has the Stacktape tools.',
    viewportOnly: true,
    reach: () => page.locator('.r-prompts').first().waitFor()
  });
});

flow('live, coding agent fails', { ...NEW_CUSTOMER, agentSetup: 'fail' }, async ({ page, start, shoot }) => {
  await start();
  await deployFromStart(page);
  await waitForLive(page);
  await shoot({
    title: 'Stacktape not added to Claude Code',
    note: 'They pressed "Add to Claude Code", but its settings file is broken.',
    reach: async () => {
      await page.getByRole('button', { name: 'Add to Claude Code' }).click();
      await page
        .getByText(/^Couldn't add Stacktape to/)
        .first()
        .waitFor();
    }
  });
});

flow('live, Codex', { ...NEW_CUSTOMER, agents: ['codex'] }, async ({ page, start, shoot }) => {
  await start();
  await deployFromStart(page);
  await shoot({
    title: 'Live with Codex',
    note: 'They analyzed the project with Codex instead of Claude Code.',
    reach: () => waitForLive(page)
  });
});

flow(
  'live, no agent and no Git host',
  { project: 'saas-starter', account: 'signed-out', agents: [] },
  async ({ page, start, shoot }) => {
    await start();
    await deployFromStart(page);
    await shoot({
      title: 'Live without a coding agent or Git host',
      note: 'No coding agent on this machine, and the repository is not pushed anywhere yet.',
      reach: () => waitForLive(page)
    });
  }
);

flow('live, Console', { ...NEW_CUSTOMER, connect: 'held' }, async (context) => {
  const { page, start, shoot } = context;
  const wizard = await start();
  await deployFromStart(page);
  await waitForLive(page);
  const tab = page.context().waitForEvent('page');
  await shoot({
    title: 'Console, waiting for the sign-in',
    note: 'They pressed "Connect to the Console". A small window opened where they sign in or create an account; they came back to look at this page.',
    viewportOnly: true,
    reach: async () => {
      await consoleRow(page).getByRole('button', { name: 'Connect to the Console' }).click();
      await page.getByText('Waiting for the Console').waitFor();
      await consoleRow(page).scrollIntoViewIfNeeded();
      await page.evaluate(() => {
        document.querySelector('.wizard-signin')?.scrollIntoView({ block: 'center' });
      });
    }
  });
  await (await tab).getByRole('button', { name: 'Signed in, one organization' }).click();
  await shoot({
    title: 'Console, connecting',
    note: 'They signed in in the window. Their AWS account is being connected (a minute or two).',
    viewportOnly: true,
    reach: async () => {
      await page.getByText('Connecting AWS account').waitFor({ timeout: 15_000 });
      await consoleRow(page).scrollIntoViewIfNeeded();
    }
  });
  wizard.release('connect');
  await shoot({
    title: 'Console connected',
    note: 'Their AWS account is connected to the Stacktape Console.',
    viewportOnly: true,
    reach: () => page.getByText('Connected to the Stacktape Console').waitFor({ timeout: 15_000 })
  });
  await page.getByRole('button', { name: 'Add to Claude Code' }).click();
  await page.getByRole('button', { name: /^Create .* file$/ }).click();
  await shoot({
    title: 'Live, everything set up',
    note: 'They connected the Console, added Stacktape to Claude Code and added the GitHub pipeline.',
    reach: async () => {
      await page.getByText(/^Commit .* and push to /).waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  });
  await shoot({
    title: 'Live, page reloaded',
    note: 'They reloaded the page after setting everything up.',
    viewportOnly: true,
    reach: async () => {
      await page.reload();
      await waitForLive(page);
    }
  });
});

flow('live, sign-in window blocked', NEW_CUSTOMER, async ({ page, start, shoot }) => {
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await start();
  await deployFromStart(page);
  await waitForLive(page);
  await shoot({
    title: 'Console, the browser blocked the window',
    note: 'They pressed "Connect to the Console" and the browser blocked the window.',
    viewportOnly: true,
    reach: async () => {
      await consoleRow(page).getByRole('button', { name: 'Connect to the Console' }).click();
      await page.getByText('Your browser blocked the sign-in window').waitFor();
      await page.evaluate(() => {
        document.querySelector('.wizard-signin')?.scrollIntoView({ block: 'center' });
      });
    }
  });
  await shoot({
    title: 'Console, sign-in canceled',
    note: 'They pressed Cancel while the page waited for the sign-in.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: 'Cancel' }).click();
      await consoleRow(page)
        .getByRole('button', { name: /^(Connect to the Console|Try again)$/ })
        .waitFor();
    }
  });
  await shoot({
    title: 'Console, not now',
    note: 'They pressed "Not now" on the Stacktape Console offer.',
    viewportOnly: true,
    reach: async () => {
      await consoleRow(page).getByRole('button', { name: 'Not now' }).click();
      await page.getByText(/later to connect this AWS account/).waitFor();
    }
  });
});

for (const [title, note, problem] of [
  ['Console, sign-in denied', 'In the Console they pressed Deny instead of Approve.', 'denied'],
  ['Console, sign-in code expired', 'They did not approve the sign-in in time.', 'expired'],
  ['Console, no internet', 'They pressed "Connect to the Console" while Stacktape could not be reached.', 'network'],
  [
    'Console, sign-in without an organization',
    'They signed in, but Stacktape could not give this machine access.',
    'exchange-failed'
  ],
  [
    'Console, choosing an organization',
    'They signed in with an account that belongs to three organizations.',
    'organizations'
  ]
] as Array<[string, string, NonNullable<WizardScenario['consoleSignIn']>]>) {
  // With a Console that signs in with a code to approve, whose page can deny it or let it run out.
  flow(title, { ...NEW_CUSTOMER, consoleSignIn: problem, signInWindow: 'unknown' }, async ({ page, start, shoot }) => {
    await start();
    await deployFromStart(page);
    await waitForLive(page);
    await shoot({
      title,
      note,
      viewportOnly: true,
      reach: async () => {
        const tab = page.context().waitForEvent('page');
        await consoleRow(page).getByRole('button', { name: 'Connect to the Console' }).click();
        const approval = await tab;
        if (problem === 'exchange-failed' || problem === 'organizations') {
          await approval.getByRole('button', { name: 'Approve' }).click();
        }
        await page
          .locator('.wizard-signin [role="alert"], .wizard-organizations, .r-next .stp-ui-alert, .stp-ui-alert')
          .first()
          .waitFor({ timeout: 15_000 });
        await page.evaluate(() => {
          document.querySelector('.wizard-signin')?.scrollIntoView({ block: 'center' });
        });
      }
    });
  });
}

flow('live, Console connection fails', { ...NEW_CUSTOMER, connect: 'fail' }, async ({ page, start, shoot }) => {
  await start();
  await deployFromStart(page);
  await waitForLive(page);
  await shoot({
    title: 'Console, connection failed',
    note: 'They signed in, but their AWS user may not create what connecting the account needs.',
    reach: async () => {
      const tab = page.context().waitForEvent('page');
      await consoleRow(page).getByRole('button', { name: 'Connect to the Console' }).click();
      await (await tab).getByRole('button', { name: 'Signed in, one organization' }).click();
      await page.getByText(/Couldn't connect AWS account .* to the Console/).waitFor({ timeout: 15_000 });
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  });
});

flow(
  'live, no sign-in from the page',
  { ...NEW_CUSTOMER, account: 'no-page-sign-in' },
  async ({ page, start, shoot }) => {
    await start();
    await deployFromStart(page);
    await waitForLive(page);
    await shoot({
      title: 'Console, sign in from the terminal',
      note: 'This CLI cannot sign in from the page. They pressed "Connect to the Console".',
      viewportOnly: true,
      reach: async () => {
        await consoleRow(page).getByRole('button', { name: 'Connect to the Console' }).click();
        await page.waitForTimeout(1500);
        await consoleRow(page).scrollIntoViewIfNeeded();
      }
    });
  }
);

flow('live, signed in', { ...NEW_CUSTOMER, account: 'signed-in' }, async ({ page, start, shoot }) => {
  await start();
  await deployFromStart(page);
  await shoot({
    title: 'Live when signed in to Stacktape',
    note: 'Someone who already uses the Stacktape Console: this machine was signed in before the deploy.',
    reach: () => waitForLive(page)
  });
});

for (const [host, name] of [
  ['github', 'GitHub'],
  ['gitlab', 'GitLab'],
  ['bitbucket', 'Bitbucket']
] as const) {
  flow(`live, ${name} pipeline`, { ...NEW_CUSTOMER, gitHost: host }, async ({ page, start, shoot }) => {
    await start();
    await deployFromStart(page);
    await waitForLive(page);
    const add = page.getByRole('button', { name: /^Create .* file$/ });
    await shoot({
      title: `${name} pipeline offered`,
      note: `The repository is on ${name}; the page offers to deploy on every push.`,
      viewportOnly: true,
      reach: () => add.scrollIntoViewIfNeeded()
    });
    await shoot({
      title: `${name} pipeline added`,
      note: `They pressed the button that writes the ${name} file.`,
      viewportOnly: true,
      reach: async () => {
        await add.click();
        await page.getByText(/^Commit .* and push to /).waitFor();
        await page
          .getByText(/^Commit .* and push to /)
          .evaluate((element) => element.scrollIntoView({ block: 'center' }));
      }
    });
    await shoot({
      title: `${name} pipeline AWS access set up`,
      note: `They pressed "Set up AWS access". Stacktape created the ${host === 'github' ? 'IAM role' : 'IAM user and its access key'} in their AWS account.`,
      viewportOnly: true,
      reach: async () => {
        await page.getByRole('button', { name: 'Set up AWS access' }).click();
        const done = page.getByText(/^Created (role|user) /);
        await done.waitFor({ timeout: 10_000 });
        await done.evaluate((element) => element.scrollIntoView({ block: 'center' }));
      }
    });
  });
}

flow(
  'live, pipeline AWS access refused',
  { ...NEW_CUSTOMER, gitHost: 'github', pipelineAccess: 'denied' },
  async ({ page, start, shoot }) => {
    await start();
    await deployFromStart(page);
    await waitForLive(page);
    await shoot({
      title: 'Pipeline AWS access refused',
      note: 'They pressed "Set up AWS access", but their AWS profile may not create IAM roles.',
      viewportOnly: true,
      reach: async () => {
        await page.getByRole('button', { name: /^Create .* file$/ }).click();
        await page.getByRole('button', { name: 'Set up AWS access' }).click();
        const refused = page.getByText(/may not change IAM/);
        await refused.waitFor({ timeout: 10_000 });
        await refused.evaluate((element) => element.scrollIntoView({ block: 'center' }));
      }
    });
  }
);

flow('live, pipeline already there', { ...NEW_CUSTOMER, existingPipeline: true }, async ({ page, start, shoot }) => {
  await start();
  await deployFromStart(page);
  await waitForLive(page);
  await shoot({
    title: 'Pipeline added beside an existing one',
    note: 'The repository already had .github/workflows/deploy.yml, so the new pipeline was written beside it.',
    viewportOnly: true,
    reach: async () => {
      await page.getByRole('button', { name: /^Create .* file$/ }).click();
      const written = page.getByText('deploy.stacktape.yml');
      await written.waitFor();
      await written.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    }
  });
});

for (const [title, note, scenario] of [
  [
    'Live with two addresses',
    'A project with a React site and an API, each with its own address.',
    { project: 'full-stack-fastapi' }
  ],
  ['Live Go API', 'A Go API in a container, with a Postgres database.', { project: 'go-clean-template' }],
  [
    'Live Remix app',
    'A Remix app (Epic Stack) in a container, with its SQLite file on a disk.',
    { project: 'epic-stack' }
  ],
  [
    'Live without an address',
    'Nothing in this app can be opened in a browser (it has only background workers).',
    { publicAddresses: false }
  ],
  [
    'Live without a price',
    'What this configuration costs could not be worked out, so the page leaves the price out.',
    { price: false }
  ]
] as Array<[string, string, Partial<WizardScenario>]>) {
  flow(title, { ...NEW_CUSTOMER, ...scenario }, async ({ page, start, shoot }) => {
    await start();
    await deployFromStart(page);
    await shoot({ title, note: `${note} ${SPED_UP}`, reach: () => waitForLive(page) });
  });
}

flow('live in production', NEW_CUSTOMER, async ({ page, start, shoot }) => {
  await start();
  await toDeploy(page);
  await page.getByRole('textbox', { name: 'Stage' }).fill('production');
  await page.waitForTimeout(1200);
  await readyToDeploy(page);
  await pressDeploy(page);
  await waitForLive(page);
  await shoot({
    title: 'Delete steps opened',
    note: 'They deployed to "production", where the database is protected from deletion, and opened "Delete steps" at the end of the page.',
    viewportOnly: true,
    reach: () => openDelete(page)
  });
});

flow('the CLI stops after the deploy', NEW_CUSTOMER, async ({ page, start, shoot }) => {
  const wizard = await start();
  await deployFromStart(page);
  await waitForLive(page);
  await shoot({
    title: 'Terminal stopped on Live',
    note: 'The app is live, and they pressed Ctrl+C in the terminal because they are done.',
    viewportOnly: true,
    reach: async () => {
      await wizard.stop();
      await page.getByText("stopped, so you can't run actions from here").waitFor({ timeout: 10_000 });
    }
  });
});
