import { expect, test } from 'bun:test';
import { pipelineAccess } from './pipeline-access';

const target = { projectName: 'saas-starter', stage: 'dev', accountId: '481516234200', profile: undefined };

test('a GitHub pipeline gets a role that only the main branch of this repository can assume', () => {
  const access = pipelineAccess({ ...target, host: 'github', repository: 'acme/saas-starter' })!;
  const lines = access.commands.split('\n');

  expect(access.roleArn).toBe('arn:aws:iam::481516234200:role/saas-starter-dev-deploy');
  expect(lines).toHaveLength(3);
  const trust = JSON.parse(/'(.*)'/.exec(lines[1]!)![1]!) as {
    Statement: Array<{ Principal: { Federated: string }; Condition: { StringEquals: Record<string, unknown> } }>;
  };
  expect(trust.Statement[0]!.Principal.Federated).toBe(
    'arn:aws:iam::481516234200:oidc-provider/token.actions.githubusercontent.com'
  );
  expect(trust.Statement[0]!.Condition.StringEquals['token.actions.githubusercontent.com:sub']).toEqual([
    'repo:acme/saas-starter:ref:refs/heads/main',
    'repo:acme/saas-starter:ref:refs/heads/master'
  ]);
});

test('every command runs as the AWS profile picked on the page', () => {
  const access = pipelineAccess({ ...target, host: 'github', repository: 'acme/saas-starter', profile: 'acme dev' })!;

  expect(access.commands.split('\n').every((line) => line.endsWith('--profile "acme dev"'))).toBe(true);
});

test('GitLab and Bitbucket get a user with an access key', () => {
  const access = pipelineAccess({ ...target, host: 'gitlab', repository: 'acme/saas-starter' })!;

  expect(access.roleArn).toBeUndefined();
  expect(access.commands.split('\n').at(-1)).toBe('aws iam create-access-key --user-name saas-starter-dev-deploy');
});

test('without the account or the repository there is no role to write for GitHub', () => {
  expect(pipelineAccess({ ...target, host: 'github', repository: undefined })).toBeUndefined();
  expect(pipelineAccess({ ...target, accountId: undefined, host: 'github', repository: 'acme/app' })).toBeUndefined();
});
