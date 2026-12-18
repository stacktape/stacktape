import { describe, expect, test } from 'bun:test';
import {
  githubTrustPolicy,
  INIT_PIPELINE_ACCESS_ENV,
  pipelineAccessPlan,
  setUpPipelineAccess,
  setUpPipelineAccessWithCli
} from './pipeline-access';
import { fakeIam } from './pipeline-access.fixture';

const target = { projectName: 'saas-starter', stage: 'dev', accountId: '481516234200' };
const rolePlan = pipelineAccessPlan({ ...target, host: 'github', repository: 'acme/saas-starter' })!;
const userPlan = pipelineAccessPlan({ ...target, host: 'gitlab', repository: 'acme/saas-starter' })!;

describe('the plan', () => {
  test('GitHub gets a role in the account, named after the project and stage', () => {
    expect(rolePlan).toEqual({
      kind: 'role',
      name: 'saas-starter-dev-deploy',
      accountId: '481516234200',
      repository: 'acme/saas-starter',
      roleArn: 'arn:aws:iam::481516234200:role/saas-starter-dev-deploy'
    });
  });

  test('GitLab and Bitbucket get a user with the same name', () => {
    expect(userPlan).toEqual({ kind: 'user', name: 'saas-starter-dev-deploy', accountId: '481516234200' });
    expect(pipelineAccessPlan({ ...target, host: 'bitbucket', repository: undefined })?.kind).toBe('user');
  });

  test('without the account, or a GitHub repository, there is nothing to create', () => {
    expect(
      pipelineAccessPlan({ ...target, accountId: undefined, host: 'gitlab', repository: undefined })
    ).toBeUndefined();
    expect(pipelineAccessPlan({ ...target, host: 'github', repository: undefined })).toBeUndefined();
  });

  test('only pushes to main or master of this repository may assume the role', () => {
    const statement = githubTrustPolicy('481516234200', 'acme/saas-starter').Statement[0]!;
    expect(statement.Principal.Federated).toBe(
      'arn:aws:iam::481516234200:oidc-provider/token.actions.githubusercontent.com'
    );
    expect(statement.Condition.StringEquals).toEqual({
      'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
      'token.actions.githubusercontent.com:sub': [
        'repo:acme/saas-starter:ref:refs/heads/main',
        'repo:acme/saas-starter:ref:refs/heads/master'
      ]
    });
  });
});

describe('GitHub', () => {
  test('creates the sign-in provider, the role with its trust policy and administrator access', async () => {
    const iam = fakeIam();
    const outcome = await setUpPipelineAccess({ plan: rolePlan, client: iam.client });

    expect(outcome).toEqual({
      ok: true,
      kind: 'role',
      roleArn: 'arn:aws:iam::481516234200:role/saas-starter-dev-deploy',
      detail: 'Created role saas-starter-dev-deploy.'
    });
    expect([...iam.providers.values()]).toEqual([['sts.amazonaws.com']]);
    const role = iam.roles.get('saas-starter-dev-deploy')!;
    expect(JSON.parse(role.trust)).toEqual(githubTrustPolicy('481516234200', 'acme/saas-starter'));
    expect([...role.policies]).toEqual(['arn:aws:iam::aws:policy/AdministratorAccess']);
  });

  test('pressed twice, it creates nothing new and leaves the same role', async () => {
    const iam = fakeIam();
    await setUpPipelineAccess({ plan: rolePlan, client: iam.client });
    const again = await setUpPipelineAccess({ plan: rolePlan, client: iam.client });

    expect(again).toMatchObject({ ok: true, roleArn: rolePlan.kind === 'role' ? rolePlan.roleArn : '' });
    expect(iam.providers.size).toBe(1);
    expect(iam.roles.size).toBe(1);
    expect(iam.calls.filter((call) => call.command === 'CreateOpenIDConnectProviderCommand')).toHaveLength(1);
  });

  test('a provider the account already has gets the AWS audience when it lacks it', async () => {
    const iam = fakeIam();
    iam.providers.set('arn:aws:iam::481516234200:oidc-provider/token.actions.githubusercontent.com', ['other']);
    await setUpPipelineAccess({ plan: rolePlan, client: iam.client });

    expect([...iam.providers.values()]).toEqual([['other', 'sts.amazonaws.com']]);
  });

  test('a profile without IAM permission is told so, naming the step and the account', async () => {
    const iam = fakeIam({ deny: 'CreateRoleCommand' });
    const outcome = await setUpPipelineAccess({ plan: rolePlan, profile: 'acme-dev', client: iam.client });

    expect(outcome).toEqual({
      ok: false,
      reason: 'denied',
      detail:
        'AWS profile acme-dev may not change IAM in account 481516234200 (AWS refused iam:CreateRole). Ask whoever manages this AWS account for IAM access, or choose a profile with administrator access.'
    });
  });
});

describe('GitLab and Bitbucket', () => {
  test('creates the user with administrator access and returns its first access key', async () => {
    const iam = fakeIam();
    const outcome = await setUpPipelineAccess({ plan: userPlan, client: iam.client });

    expect(outcome).toEqual({
      ok: true,
      kind: 'user',
      detail: 'Created user saas-starter-dev-deploy with an access key.',
      accessKey: { accessKeyId: 'AKIAFAKE1', secretAccessKey: 'fake-secret-1' }
    });
    expect([...iam.users.get('saas-starter-dev-deploy')!.policies]).toEqual([
      'arn:aws:iam::aws:policy/AdministratorAccess'
    ]);
  });

  test('pressed twice, it makes no second key unless asked, and stops at the two AWS allows', async () => {
    const iam = fakeIam();
    await setUpPipelineAccess({ plan: userPlan, client: iam.client });

    expect(await setUpPipelineAccess({ plan: userPlan, client: iam.client })).toMatchObject({
      ok: false,
      reason: 'key-exists'
    });
    expect(iam.users.get('saas-starter-dev-deploy')!.keys).toHaveLength(1);

    expect(await setUpPipelineAccess({ plan: userPlan, client: iam.client, newKey: true })).toMatchObject({
      ok: true,
      detail: 'Made a new access key for user saas-starter-dev-deploy.'
    });
    expect(await setUpPipelineAccess({ plan: userPlan, client: iam.client, newKey: true })).toMatchObject({
      ok: false,
      reason: 'key-limit'
    });
    expect(iam.users.get('saas-starter-dev-deploy')!.keys).toHaveLength(2);
  });

  test('without permission to make a key, it says which step AWS refused', async () => {
    const iam = fakeIam({ deny: 'CreateAccessKeyCommand' });
    const outcome = await setUpPipelineAccess({ plan: userPlan, client: iam.client });

    expect(outcome).toMatchObject({ ok: false, reason: 'denied' });
    expect(outcome.ok === false && outcome.detail).toContain('These AWS credentials may not change IAM');
    expect(outcome.ok === false && outcome.detail).toContain('iam:CreateAccessKey');
  });
});

describe('an account connected to Stacktape', () => {
  const place = { stage: 'dev', region: 'eu-west-1', awsAccount: 'production' };

  test('a child command creates the access with the credentials a deploy there gets', async () => {
    const iam = fakeIam();
    const outcome = await setUpPipelineAccessWithCli({
      ...place,
      plan: userPlan,
      newKey: false,
      run: async ({ args, environment }) => {
        expect(args).toEqual(['deploy', '--stage', 'dev', '--region', 'eu-west-1', '--awsAccount', 'production']);
        const request = JSON.parse(environment![INIT_PIPELINE_ACCESS_ENV]!);
        expect(request).toEqual({ plan: userPlan, newKey: false });
        const result = await setUpPipelineAccess({ ...request, client: iam.client, awsAccount: 'production' });
        return { ok: true, message: '', data: { result } };
      }
    });
    expect(outcome).toMatchObject({ ok: true, kind: 'user', accessKey: { accessKeyId: 'AKIAFAKE1' } });
  });

  test('a refusal names the connection, and a command that fails says why', async () => {
    const iam = fakeIam({ deny: 'CreateUserCommand' });
    const refused = await setUpPipelineAccess({ plan: userPlan, client: iam.client, awsAccount: 'production' });
    expect(refused.ok === false && refused.detail).toContain("Stacktape's connection to production may not change IAM");

    expect(
      await setUpPipelineAccessWithCli({
        ...place,
        plan: rolePlan,
        newKey: false,
        run: async () => ({ ok: false, message: 'The connection was removed.' })
      })
    ).toEqual({ ok: false, reason: 'failed', detail: "Couldn't set up AWS access: The connection was removed." });
  });
});
