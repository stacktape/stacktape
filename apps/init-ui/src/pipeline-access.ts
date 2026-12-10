import { quoteArgument } from './deploy-commands';

/**
 * The AWS identity a written pipeline deploys as. The wizard does not create it: it prints the commands that do, so
 * the person sees what they allow before they run them.
 */

const ADMINISTRATOR = 'arn:aws:iam::aws:policy/AdministratorAccess';
const GITHUB_OIDC = 'token.actions.githubusercontent.com';
const MAX_IAM_NAME = 64;

const MAIN_BRANCHES: readonly string[] = ['main', 'master'];

/**
 * The branches a written pipeline deploys from, as `init/cicd/templates.ts` of the CLI writes them. GitLab's file
 * names none: it deploys from whichever branch is the project's default.
 */
export const pipelineBranches = (host: string): readonly string[] | undefined =>
  host === 'gitlab' ? undefined : MAIN_BRANCHES;

const identityNameOf = (projectName: string, stage: string): string =>
  `${projectName}-${stage}-deploy`.replace(/[^\w+=,.@-]/g, '-').slice(-MAX_IAM_NAME);

export type PipelineAccess = {
  /** One command per line. */
  commands: string;
  /** What to store as `AWS_DEPLOY_ROLE_ARN`, where the pipeline assumes a role. */
  roleArn?: string;
};

/**
 * The commands that let a pipeline deploy to the account: on GitHub a role only this repository's main branch can
 * assume, elsewhere a user with an access key. Undefined when the account or the repository is not known.
 */
export const pipelineAccess = ({
  host,
  projectName,
  stage,
  accountId,
  repository,
  profile
}: {
  host: string;
  projectName: string;
  stage: string;
  accountId: string | undefined;
  /** `owner/name`. */
  repository: string | undefined;
  /** The AWS profile picked on the page. */
  profile: string | undefined;
}): PipelineAccess | undefined => {
  const name = identityNameOf(projectName, stage);
  const aws = (command: string) =>
    `aws iam ${command}${profile === undefined ? '' : ` --profile ${quoteArgument(profile)}`}`;
  if (host !== 'github') {
    return {
      commands: [
        aws(`create-user --user-name ${name}`),
        aws(`attach-user-policy --user-name ${name} --policy-arn ${ADMINISTRATOR}`),
        aws(`create-access-key --user-name ${name}`)
      ].join('\n')
    };
  }
  if (accountId === undefined || repository === undefined) return undefined;
  const trust = {
    Version: '2012-10-17',
    Statement: [
      {
        Effect: 'Allow',
        Principal: { Federated: `arn:aws:iam::${accountId}:oidc-provider/${GITHUB_OIDC}` },
        Action: 'sts:AssumeRoleWithWebIdentity',
        Condition: {
          StringEquals: {
            [`${GITHUB_OIDC}:aud`]: 'sts.amazonaws.com',
            [`${GITHUB_OIDC}:sub`]: MAIN_BRANCHES.map((branch) => `repo:${repository}:ref:refs/heads/${branch}`)
          }
        }
      }
    ]
  };
  return {
    commands: [
      aws(`create-open-id-connect-provider --url https://${GITHUB_OIDC} --client-id-list sts.amazonaws.com`),
      aws(`create-role --role-name ${name} --assume-role-policy-document '${JSON.stringify(trust)}'`),
      aws(`attach-role-policy --role-name ${name} --policy-arn ${ADMINISTRATOR}`)
    ].join('\n'),
    roleArn: `arn:aws:iam::${accountId}:role/${name}`
  };
};
