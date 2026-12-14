import type { IAMClient } from '@aws-sdk/client-iam';

type Call = { command: string; input: Record<string, unknown> };

const awsError = (name: string, message = name) => Object.assign(new Error(message), { name });

/** IAM as far as `pipeline-access.ts` uses it, in memory, with every call recorded. For tests. */
export const fakeIam = ({ deny }: { deny?: string } = {}) => {
  const providers = new Map<string, string[]>();
  const roles = new Map<string, { trust: string; policies: Set<string> }>();
  const users = new Map<string, { policies: Set<string>; keys: string[] }>();
  const calls: Call[] = [];
  let keyNumber = 0;
  const handle = (command: string, input: Record<string, unknown>): unknown => {
    if (deny === command) throw awsError('AccessDenied', `User is not authorized to perform: iam:${command}`);
    switch (command) {
      case 'GetOpenIDConnectProviderCommand': {
        const audiences = providers.get(String(input.OpenIDConnectProviderArn));
        if (audiences === undefined) throw awsError('NoSuchEntityException');
        return { ClientIDList: audiences };
      }
      case 'CreateOpenIDConnectProviderCommand': {
        const arn = `arn:aws:iam::481516234200:oidc-provider/${String(input.Url).replace('https://', '')}`;
        if (providers.has(arn)) throw awsError('EntityAlreadyExistsException');
        providers.set(arn, input.ClientIDList as string[]);
        return { OpenIDConnectProviderArn: arn };
      }
      case 'AddClientIDToOpenIDConnectProviderCommand':
        providers.get(String(input.OpenIDConnectProviderArn))!.push(String(input.ClientID));
        return {};
      case 'CreateRoleCommand': {
        const name = String(input.RoleName);
        if (roles.has(name)) throw awsError('EntityAlreadyExistsException');
        roles.set(name, { trust: String(input.AssumeRolePolicyDocument), policies: new Set() });
        return { Role: { Arn: `arn:aws:iam::481516234200:role/${name}` } };
      }
      case 'UpdateAssumeRolePolicyCommand':
        roles.get(String(input.RoleName))!.trust = String(input.PolicyDocument);
        return {};
      case 'AttachRolePolicyCommand':
        roles.get(String(input.RoleName))!.policies.add(String(input.PolicyArn));
        return {};
      case 'CreateUserCommand': {
        const name = String(input.UserName);
        if (users.has(name)) throw awsError('EntityAlreadyExistsException');
        users.set(name, { policies: new Set(), keys: [] });
        return {};
      }
      case 'AttachUserPolicyCommand':
        users.get(String(input.UserName))!.policies.add(String(input.PolicyArn));
        return {};
      case 'ListAccessKeysCommand':
        return { AccessKeyMetadata: users.get(String(input.UserName))!.keys.map((id) => ({ AccessKeyId: id })) };
      case 'CreateAccessKeyCommand': {
        keyNumber += 1;
        const id = `AKIAFAKE${keyNumber}`;
        users.get(String(input.UserName))!.keys.push(id);
        return { AccessKey: { AccessKeyId: id, SecretAccessKey: `fake-secret-${keyNumber}` } };
      }
      default:
        throw new Error(`The fake IAM has no ${command}.`);
    }
  };
  const send = async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
    calls.push({ command: command.constructor.name, input: command.input });
    return handle(command.constructor.name, command.input);
  };
  return { client: { send } as unknown as Pick<IAMClient, 'send'>, providers, roles, users, calls };
};
