import { IAMClient, type ServiceOutputTypes } from '@aws-sdk/client-iam';
import { isRecord } from '@utils/misc';

type Call = { command: string; input: Record<string, unknown> };

const awsError = (name: string, message = name) => Object.assign(new Error(message), { name });

/** What IAM has under `name`, or the error IAM answers for a missing one. */
const existing = <Value>(entities: Map<string, Value>, name: unknown): Value => {
  const entity = entities.get(String(name));
  if (entity === undefined) throw awsError('NoSuchEntityException');
  return entity;
};

/** IAM as far as `pipeline-access.ts` uses it, in memory, with every call recorded. For tests. */
export const fakeIam = ({ deny }: { deny?: string } = {}) => {
  const providers = new Map<string, string[]>();
  const roles = new Map<string, { trust: string; policies: Set<string> }>();
  const users = new Map<string, { policies: Set<string>; keys: string[] }>();
  const calls: Call[] = [];
  let keyNumber = 0;
  const handle = (command: string, input: Record<string, unknown>): ServiceOutputTypes => {
    if (deny === command) throw awsError('AccessDenied', `User is not authorized to perform: iam:${command}`);
    const $metadata = {};
    switch (command) {
      case 'GetOpenIDConnectProviderCommand': {
        const audiences = providers.get(String(input.OpenIDConnectProviderArn));
        if (audiences === undefined) throw awsError('NoSuchEntityException');
        return { ClientIDList: audiences, $metadata };
      }
      case 'CreateOpenIDConnectProviderCommand': {
        const arn = `arn:aws:iam::481516234200:oidc-provider/${String(input.Url).replace('https://', '')}`;
        if (providers.has(arn)) throw awsError('EntityAlreadyExistsException');
        providers.set(arn, Array.isArray(input.ClientIDList) ? input.ClientIDList.map(String) : []);
        return { OpenIDConnectProviderArn: arn, $metadata };
      }
      case 'AddClientIDToOpenIDConnectProviderCommand':
        existing(providers, input.OpenIDConnectProviderArn).push(String(input.ClientID));
        return { $metadata };
      case 'CreateRoleCommand': {
        const name = String(input.RoleName);
        if (roles.has(name)) throw awsError('EntityAlreadyExistsException');
        roles.set(name, { trust: String(input.AssumeRolePolicyDocument), policies: new Set() });
        return {
          Role: {
            Arn: `arn:aws:iam::481516234200:role/${name}`,
            Path: '/',
            RoleName: name,
            RoleId: name,
            CreateDate: new Date(0)
          },
          $metadata
        };
      }
      case 'UpdateAssumeRolePolicyCommand':
        existing(roles, input.RoleName).trust = String(input.PolicyDocument);
        return { $metadata };
      case 'AttachRolePolicyCommand':
        existing(roles, input.RoleName).policies.add(String(input.PolicyArn));
        return { $metadata };
      case 'CreateUserCommand': {
        const name = String(input.UserName);
        if (users.has(name)) throw awsError('EntityAlreadyExistsException');
        users.set(name, { policies: new Set(), keys: [] });
        return { $metadata };
      }
      case 'AttachUserPolicyCommand':
        existing(users, input.UserName).policies.add(String(input.PolicyArn));
        return { $metadata };
      case 'ListAccessKeysCommand':
        return {
          AccessKeyMetadata: existing(users, input.UserName).keys.map((id) => ({ AccessKeyId: id })),
          $metadata
        };
      case 'CreateAccessKeyCommand': {
        keyNumber += 1;
        const id = `AKIAFAKE${keyNumber}`;
        const userName = String(input.UserName);
        existing(users, userName).keys.push(id);
        return {
          AccessKey: {
            UserName: userName,
            AccessKeyId: id,
            Status: 'Active',
            SecretAccessKey: `fake-secret-${keyNumber}`
          },
          $metadata
        };
      }
      default:
        throw new Error(`The fake IAM has no ${command}.`);
    }
  };
  // A real client whose first middleware answers every command, so nothing is signed or sent.
  const client = new IAMClient({
    region: 'us-east-1',
    credentials: { accessKeyId: 'AKIAFAKE', secretAccessKey: 'fake-secret' }
  });
  client.middlewareStack.add(
    (_next, context) => async (args) => {
      const command = context.commandName ?? '';
      const input = isRecord(args.input) ? args.input : {};
      calls.push({ command, input });
      return { output: handle(command, input), response: {} };
    },
    { step: 'initialize', name: 'fakeIam', priority: 'high' }
  );
  return { client, providers, roles, users, calls };
};
