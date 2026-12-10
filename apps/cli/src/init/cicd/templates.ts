import { shellQuote } from '../../config/cli/public-names';
/**
 * Deployment pipelines, one per host we support.
 *
 * Three decisions run through all of them, and they are the difference between a pipeline someone
 * keeps and one they delete:
 *
 * **Credentials are never generated.** Every template names the secrets it needs and stops there. A
 * generator that invents an access key, or worse writes one into a file, is a security incident with
 * a nice UX. GitHub gets OIDC — no long-lived key at all — because it is the one host where we can
 * assume a role without the user storing anything. GitLab and Bitbucket get access keys, because
 * OIDC on those requires per-project setup we cannot do from here and cannot verify.
 *
 * **One branch, one stage.** A pipeline that deploys three environments on a branching model we
 * guessed is a pipeline that surprises someone. This deploys the default branch to one stage, and the
 * comment says how to add more.
 *
 * **The CLI is pinned to the version that wrote the file.** An unpinned `@latest` in CI means a
 * Stacktape release can change what someone's pipeline does without them touching it.
 */

import type { GitHost } from './detect-host';

export type PipelineInputs = {
  /** Path to the configuration this pipeline should deploy, relative to the repository root. */
  configPath: string;
  stage: string;
  region: string;
  projectName: string;
  /** Pinned into the pipeline so CI runs the version this was generated against. */
  cliVersion: string;
};

export type PipelineTemplate = {
  /** Where the file goes, relative to the repository root. */
  path: string;
  contents: string;
  /**
   * What the user must add on the host before this runs.
   *
   * Shown in the wizard and printed in the terminal. Nothing here is created for them: these are
   * their credentials in their account, and a tool that sets them up quietly is a tool nobody can audit.
   */
  requiredSecrets: Array<{ name: string; description: string }>;
  /** One sentence about how the pipeline authenticates, for the screen that shows it. */
  authSummary: string;
};

/**
 * Optional. Without it the pipeline deploys with the AWS credentials alone, like a signed-out CLI; with it, each
 * deploy is recorded in the Stacktape Console. CI has no `stacktape login` session to fall back on.
 */
const STACKTAPE_API_KEY_SECRET = {
  name: 'STACKTAPE_API_KEY',
  description:
    'Optional. A Stacktape API key, so deploys from this pipeline appear in the Stacktape Console. Without it, the pipeline deploys with the AWS credentials alone.'
};

const AWS_KEY_SECRETS = [
  {
    name: 'AWS_ACCESS_KEY_ID',
    description: 'Access key for a deployment user in your AWS account.'
  },
  {
    name: 'AWS_SECRET_ACCESS_KEY',
    description: 'Secret for that access key. Store it as a masked, protected variable.'
  }
];

const github = ({ configPath, stage, region, projectName, cliVersion }: PipelineInputs): PipelineTemplate => ({
  path: '.github/workflows/deploy.yml',
  authSummary: "Assumes an IAM role through GitHub's OIDC provider, so no AWS key is stored in your repository.",
  requiredSecrets: [
    {
      name: 'AWS_DEPLOY_ROLE_ARN',
      description:
        'ARN of an IAM role your repository may assume. Create it with GitHub as an OIDC provider and trust this repository.'
    },
    STACKTAPE_API_KEY_SECRET
  ],
  contents: `# Created by stacktape init. You can edit this file.
#
# Add these secrets in Settings > Secrets and variables > Actions:
#   AWS_DEPLOY_ROLE_ARN   IAM role that trusts this repository
#   STACKTAPE_API_KEY     optional, shows deploys in the Stacktape Console
#
# To deploy another stage, copy the job and change --stage.

name: Deploy

on:
  push:
    branches: [main, master]
  workflow_dispatch:

# Lets GitHub get AWS credentials using AWS_DEPLOY_ROLE_ARN.
permissions:
  id-token: write
  contents: read

# Queue runs so only one deploy runs at a time.
concurrency:
  group: deploy-${stage}
  cancel-in-progress: false

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5

      - uses: aws-actions/configure-aws-credentials@v5
        with:
          role-to-assume: \${{ secrets.AWS_DEPLOY_ROLE_ARN }}
          aws-region: ${region}

      # Pinned so new Stacktape releases don't change this pipeline.
      - run: npm install -g stacktape@${cliVersion}

      - env:
          STACKTAPE_API_KEY: \${{ secrets.STACKTAPE_API_KEY }}
        run: |
          stacktape deploy \\
            --config ${shellQuote(configPath)} \\
            --project ${shellQuote(projectName)} \\
            --stage ${shellQuote(stage)} \\
            --region ${shellQuote(region)} \\
            --yes
`
});

const gitlab = ({ configPath, stage, region, projectName, cliVersion }: PipelineInputs): PipelineTemplate => ({
  path: '.gitlab-ci.yml',
  authSummary: 'Uses an AWS access key stored as a masked, protected CI/CD variable.',
  requiredSecrets: [...AWS_KEY_SECRETS, STACKTAPE_API_KEY_SECRET],
  contents: `# Created by stacktape init. You can edit this file.
#
# Add these masked, protected variables in Settings > CI/CD > Variables:
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
#   STACKTAPE_API_KEY     optional, shows deploys in the Stacktape Console

stages:
  - deploy

deploy:
  stage: deploy
  image: node:24
  # Queue runs so only one deploy runs at a time.
  resource_group: deploy-${stage}
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    # Pinned so new Stacktape releases don't change this pipeline.
    - npm install -g stacktape@${cliVersion}
    - >
      stacktape deploy
      --config ${shellQuote(configPath)}
      --project ${shellQuote(projectName)}
      --stage ${shellQuote(stage)}
      --region ${shellQuote(region)}
      --yes
`
});

const bitbucket = ({ configPath, stage, region, projectName, cliVersion }: PipelineInputs): PipelineTemplate => ({
  path: 'bitbucket-pipelines.yml',
  authSummary: 'Uses an AWS access key stored as a secured repository variable.',
  requiredSecrets: [...AWS_KEY_SECRETS, STACKTAPE_API_KEY_SECRET],
  contents: `# Created by stacktape init. You can edit this file.
#
# Add these secured variables in Repository settings > Repository variables:
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
#   STACKTAPE_API_KEY     optional, shows deploys in the Stacktape Console

image: node:24

pipelines:
  branches:
    main:
      - step: &deploy
          name: Deploy
          deployment: ${stage}
          script:
            # Pinned so new Stacktape releases don't change this pipeline.
            - npm install -g stacktape@${cliVersion}
            - >
              stacktape deploy
              --config ${shellQuote(configPath)}
              --project ${shellQuote(projectName)}
              --stage ${shellQuote(stage)}
              --region ${shellQuote(region)}
              --yes
    master:
      - step: *deploy
`
});

const BUILDERS: Record<GitHost, (inputs: PipelineInputs) => PipelineTemplate> = {
  github,
  gitlab,
  bitbucket
};

export const pipelineFor = (host: GitHost, inputs: PipelineInputs): PipelineTemplate => BUILDERS[host](inputs);
