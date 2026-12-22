/**
 * The AWS identity a written pipeline deploys as, created from the wizard with the credentials the deploy uses: on
 * GitHub a role only the repository's main branches can assume, elsewhere a user with an access key. The page says what
 * this creates, in which account, before anything is created. Pressing it again finds what is there and creates only
 * what is missing.
 */

import {
  AddClientIDToOpenIDConnectProviderCommand,
  AttachRolePolicyCommand,
  AttachUserPolicyCommand,
  CreateAccessKeyCommand,
  CreateOpenIDConnectProviderCommand,
  CreateRoleCommand,
  CreateUserCommand,
  GetOpenIDConnectProviderCommand,
  IAMClient,
  ListAccessKeysCommand,
  UpdateAssumeRolePolicyCommand,
  type IAMClientConfig
} from '@aws-sdk/client-iam';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { createFetchHandler } from 'src/aws/fetch-handler';
import { runCliForResult } from '../deploy/stacktape-account';
import { errorMessage } from '@utils/misc';
import { z } from 'zod';

/**
 * Set on a `stacktape deploy` child to what it creates instead of deploying (`PipelineAccessRequest`): the wizard
 * reaches a connected account only through a command, which gets that account's credentials as a deploy does.
 */
export const INIT_PIPELINE_ACCESS_ENV = 'STACKTAPE_INIT_PIPELINE_ACCESS';

const ADMINISTRATOR = 'arn:aws:iam::aws:policy/AdministratorAccess';
const GITHUB_OIDC = 'token.actions.githubusercontent.com';
const GITHUB_AUDIENCE = 'sts.amazonaws.com';
const MAX_IAM_NAME = 64;
/** AWS allows a user two access keys. */
const MAX_ACCESS_KEYS = 2;

/** The branches a GitHub pipeline deploys from, as `templates.ts` writes them. */
const MAIN_BRANCHES: readonly string[] = ['main', 'master'];

export type PipelineAccessPlan =
  | { kind: 'role'; name: string; accountId: string; repository: string; roleArn: string }
  | { kind: 'user'; name: string; accountId: string };

/**
 * What the access for this pipeline is, or undefined when it cannot be said yet: the account is not known, or a GitHub
 * repository has no `owner/name`.
 */
export const pipelineAccessPlan = ({
  host,
  projectName,
  stage,
  accountId,
  repository
}: {
  host: string;
  projectName: string;
  stage: string;
  accountId: string | undefined;
  /** `owner/name`. */
  repository: string | undefined;
}): PipelineAccessPlan | undefined => {
  if (accountId === undefined) return undefined;
  const name = `${projectName}-${stage}-deploy`.replace(/[^\w+=,.@-]/g, '-').slice(-MAX_IAM_NAME);
  if (host !== 'github') return { kind: 'user', name, accountId };
  if (repository === undefined) return undefined;
  return { kind: 'role', name, accountId, repository, roleArn: `arn:aws:iam::${accountId}:role/${name}` };
};

/** Only pushes to the main branches of this repository may assume the role. */
export const githubTrustPolicy = (accountId: string, repository: string) => ({
  Version: '2012-10-17',
  Statement: [
    {
      Effect: 'Allow',
      Principal: { Federated: `arn:aws:iam::${accountId}:oidc-provider/${GITHUB_OIDC}` },
      Action: 'sts:AssumeRoleWithWebIdentity',
      Condition: {
        StringEquals: {
          [`${GITHUB_OIDC}:aud`]: GITHUB_AUDIENCE,
          [`${GITHUB_OIDC}:sub`]: MAIN_BRANCHES.map((branch) => `repo:${repository}:ref:refs/heads/${branch}`)
        }
      }
    }
  ]
});

export type PipelineAccessOutcome =
  | { ok: true; kind: 'role'; roleArn: string; detail: string }
  | {
      ok: true;
      kind: 'user';
      detail: string;
      /** Shown once on the page and kept nowhere else. */
      accessKey: { accessKeyId: string; secretAccessKey: string };
    }
  | { ok: false; reason: 'denied' | 'key-exists' | 'key-limit' | 'failed'; detail: string };

const errorNameOf = (error: unknown) => (error instanceof Error ? error.name : '');
const isDenied = (error: unknown) =>
  ['AccessDenied', 'AccessDeniedException', 'UnauthorizedOperation'].includes(errorNameOf(error)) ||
  /not authorized to perform/i.test(errorMessage(error));

type IamSend = Pick<IAMClient, 'send'>;
/** The IAM action running, named when AWS refuses it. */
type SetupProgress = { step: string };

/** The GitHub OIDC provider and a role that only the repository's main branches can assume. */
const setUpRoleAccess = async (
  plan: Extract<PipelineAccessPlan, { kind: 'role' }>,
  client: IamSend,
  progress: SetupProgress
): Promise<PipelineAccessOutcome> => {
  progress.step = 'iam:GetOpenIDConnectProvider';
  const providerArn = `arn:aws:iam::${plan.accountId}:oidc-provider/${GITHUB_OIDC}`;
  const provider = await client
    .send(new GetOpenIDConnectProviderCommand({ OpenIDConnectProviderArn: providerArn }))
    .catch((error: unknown) => {
      if (errorNameOf(error) === 'NoSuchEntityException') return undefined;
      throw error;
    });
  if (provider === undefined) {
    progress.step = 'iam:CreateOpenIDConnectProvider';
    await client
      .send(new CreateOpenIDConnectProviderCommand({ Url: `https://${GITHUB_OIDC}`, ClientIDList: [GITHUB_AUDIENCE] }))
      .catch((error: unknown) => {
        if (errorNameOf(error) !== 'EntityAlreadyExistsException') throw error;
      });
  } else if (!(provider.ClientIDList ?? []).includes(GITHUB_AUDIENCE)) {
    progress.step = 'iam:AddClientIDToOpenIDConnectProvider';
    await client.send(
      new AddClientIDToOpenIDConnectProviderCommand({
        OpenIDConnectProviderArn: providerArn,
        ClientID: GITHUB_AUDIENCE
      })
    );
  }
  const trust = JSON.stringify(githubTrustPolicy(plan.accountId, plan.repository));
  progress.step = 'iam:CreateRole';
  const created = await client
    .send(new CreateRoleCommand({ RoleName: plan.name, AssumeRolePolicyDocument: trust }))
    .catch((error: unknown) => {
      if (errorNameOf(error) === 'EntityAlreadyExistsException') return undefined;
      throw error;
    });
  if (created === undefined) {
    // A role of this name is this pipeline's from an earlier press: it gets the same trust again.
    progress.step = 'iam:UpdateAssumeRolePolicy';
    await client.send(new UpdateAssumeRolePolicyCommand({ RoleName: plan.name, PolicyDocument: trust }));
  } else if (created.Role?.Arn !== undefined && created.Role.Arn !== plan.roleArn) {
    return {
      ok: false,
      reason: 'failed',
      detail: `AWS created the role in another account than ${plan.accountId}: ${created.Role.Arn}. Check the AWS profile and try again.`
    };
  }
  progress.step = 'iam:AttachRolePolicy';
  await client.send(new AttachRolePolicyCommand({ RoleName: plan.name, PolicyArn: ADMINISTRATOR }));
  return {
    ok: true,
    kind: 'role',
    roleArn: plan.roleArn,
    detail:
      created === undefined
        ? `Role ${plan.name} was already there. Stacktape set its trust policy and access again.`
        : `Created role ${plan.name}.`
  };
};

/** A user with administrator access and a new access key. */
const setUpUserAccess = async (
  plan: Extract<PipelineAccessPlan, { kind: 'user' }>,
  newKey: boolean,
  client: IamSend,
  progress: SetupProgress
): Promise<PipelineAccessOutcome> => {
  progress.step = 'iam:CreateUser';
  const existed = await client
    .send(new CreateUserCommand({ UserName: plan.name }))
    .then(() => false)
    .catch((error: unknown) => {
      if (errorNameOf(error) === 'EntityAlreadyExistsException') return true;
      throw error;
    });
  progress.step = 'iam:AttachUserPolicy';
  await client.send(new AttachUserPolicyCommand({ UserName: plan.name, PolicyArn: ADMINISTRATOR }));
  if (existed) {
    progress.step = 'iam:ListAccessKeys';
    const keys = (await client.send(new ListAccessKeysCommand({ UserName: plan.name }))).AccessKeyMetadata ?? [];
    if (keys.length >= MAX_ACCESS_KEYS) {
      return {
        ok: false,
        reason: 'key-limit',
        detail: `User ${plan.name} already has two access keys, the most AWS allows. Delete the one you don't use in the IAM console, then try again.`
      };
    }
    if (keys.length > 0 && !newKey) {
      return {
        ok: false,
        reason: 'key-exists',
        detail: `User ${plan.name} already has an access key. AWS shows a key's secret only once, so Stacktape can't show it again.`
      };
    }
  }
  progress.step = 'iam:CreateAccessKey';
  const key = (await client.send(new CreateAccessKeyCommand({ UserName: plan.name }))).AccessKey;
  if (key?.AccessKeyId === undefined || key.SecretAccessKey === undefined) {
    return { ok: false, reason: 'failed', detail: "AWS didn't return the new access key. Try again." };
  }
  return {
    ok: true,
    kind: 'user',
    detail: existed ? `Made a new access key for user ${plan.name}.` : `Created user ${plan.name} with an access key.`,
    accessKey: { accessKeyId: key.AccessKeyId, secretAccessKey: key.SecretAccessKey }
  };
};

/** Creates what the plan names, or finds it there already. The IAM client is injected by tests. */
export const setUpPipelineAccess = async ({
  plan,
  profile,
  awsAccount,
  newKey = false,
  client = iamClientFor(profile)
}: {
  plan: PipelineAccessPlan;
  /** The AWS profile the deploy uses, named in a refusal. Absent: the AWS SDK's own default chain. */
  profile?: string;
  /** The connected account `client` has credentials for, named in a refusal instead of a profile. */
  awsAccount?: string;
  /** A user that has an access key already gets another one. Otherwise one that has a key is left alone. */
  newKey?: boolean;
  client?: Pick<IAMClient, 'send'>;
}): Promise<PipelineAccessOutcome> => {
  const progress: SetupProgress = { step: '' };
  try {
    return plan.kind === 'role'
      ? await setUpRoleAccess(plan, client, progress)
      : await setUpUserAccess(plan, newKey, client, progress);
  } catch (error) {
    const who =
      awsAccount !== undefined
        ? `Stacktape's connection to ${awsAccount}`
        : profile === undefined
          ? 'These AWS credentials'
          : `AWS profile ${profile}`;
    if (isDenied(error)) {
      return {
        ok: false,
        reason: 'denied',
        detail: `${who} may not change IAM in account ${plan.accountId} (AWS refused ${progress.step}). Ask whoever manages this AWS account for IAM access, or choose a profile with administrator access.`
      };
    }
    return {
      ok: false,
      reason: 'failed',
      detail: `Couldn't set up AWS access (${progress.step}): ${errorMessage(error)}`
    };
  }
};

export type PipelineAccessRequest = { plan: PipelineAccessPlan; newKey: boolean };

const pipelineAccessPlanSchema: z.ZodType<PipelineAccessPlan> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('role'),
    name: z.string(),
    accountId: z.string(),
    repository: z.string(),
    roleArn: z.string()
  }),
  z.object({ kind: z.literal('user'), name: z.string(), accountId: z.string() })
]);

/** The request the wizard sets in {@link INIT_PIPELINE_ACCESS_ENV} for the child command. */
export const pipelineAccessRequestSchema: z.ZodType<PipelineAccessRequest> = z.object({
  plan: pipelineAccessPlanSchema,
  newKey: z.boolean()
});

const pipelineAccessOutcomeSchema: z.ZodType<PipelineAccessOutcome> = z.union([
  z.object({ ok: z.literal(true), kind: z.literal('role'), roleArn: z.string(), detail: z.string() }),
  z.object({
    ok: z.literal(true),
    kind: z.literal('user'),
    detail: z.string(),
    accessKey: z.object({ accessKeyId: z.string(), secretAccessKey: z.string() })
  }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['denied', 'key-exists', 'key-limit', 'failed']),
    detail: z.string()
  })
]);

/** The same for an account connected to Stacktape, in a child command that gets that account's credentials. */
export const setUpPipelineAccessWithCli = async ({
  plan,
  newKey,
  stage,
  region,
  awsAccount,
  run = runCliForResult
}: PipelineAccessRequest & {
  /** The deploy command asks for both; nothing is created in them. */
  stage: string;
  region: string;
  awsAccount: string;
  run?: typeof runCliForResult;
}): Promise<PipelineAccessOutcome> => {
  const result = await run({
    args: ['deploy', '--stage', stage, '--region', region, '--awsAccount', awsAccount],
    environment: { [INIT_PIPELINE_ACCESS_ENV]: JSON.stringify({ plan, newKey } satisfies PipelineAccessRequest) },
    timeoutMs: 90_000,
    timeoutMessage: 'AWS did not answer. Try again.'
  });
  if (result.ok === false) {
    return { ok: false, reason: 'failed', detail: `Couldn't set up AWS access: ${result.message}` };
  }
  // A command's return value arrives under `result`.
  const answered = z.object({ result: pipelineAccessOutcomeSchema }).safeParse(result.data);
  if (!answered.success) {
    return { ok: false, reason: 'failed', detail: "Couldn't set up AWS access: the command answered something else." };
  }
  return answered.data.result;
};

const iamClientFor = (profile: string | undefined) =>
  pipelineIamClient(fromNodeProviderChain({ ...(profile === undefined ? {} : { profile }), maxRetries: 1 }));

export const pipelineIamClient = (credentials: IAMClientConfig['credentials']) =>
  new IAMClient({
    // IAM is global; its endpoint lives in us-east-1.
    region: 'us-east-1',
    credentials,
    // Bun's `node:https` stalls against the AWS SDK; every client in this CLI uses fetch instead.
    requestHandler: createFetchHandler({ requestTimeout: 15_000 }),
    maxAttempts: 2
  });
