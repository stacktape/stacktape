import { valueText, compareCodeUnits, valueAtPath } from '@utils/misc';
import type { Policy } from '@stacktape/cloudformation/resources/aws-iam-role';
import type { TuiManager as Printer } from '@application-services/tui-manager';
import type { GetRoleCommandOutput, IAMClient } from '@aws-sdk/client-iam';
import { requireAwsField } from './response';
import {
  AttachRolePolicyCommand,
  CreateRoleCommand,
  DeleteRolePolicyCommand,
  GetRoleCommand,
  ListRolePoliciesCommand,
  MalformedPolicyDocumentException,
  NoSuchEntityException,
  PutRolePermissionsBoundaryCommand,
  PutRolePolicyCommand,
  SimulatePrincipalPolicyCommand,
  UpdateAssumeRolePolicyCommand,
  waitUntilRoleExists
} from '@aws-sdk/client-iam';

type ErrorHandlerFactory = (message: string) => (error: Error) => never;

export class AwsIam {
  readonly #createClient: () => IAMClient;
  readonly #getErrorHandler: ErrorHandlerFactory;
  readonly #printer?: Printer;
  readonly #getPermissionsBoundary: () => string | undefined;

  constructor({
    createClient,
    getErrorHandler,
    printer,
    getPermissionsBoundary = () => undefined
  }: {
    createClient: () => IAMClient;
    getErrorHandler: ErrorHandlerFactory;
    printer?: Printer;
    /** The boundary every role in the account must carry, for an account connected with deploy limits. */
    getPermissionsBoundary?: () => string | undefined;
  }) {
    this.#createClient = createClient;
    this.#getErrorHandler = getErrorHandler;
    this.#printer = printer;
    this.#getPermissionsBoundary = getPermissionsBoundary;
  }

  /**
   * In an account connected with deploy limits, IAM refuses to change a role's trust or policies until the role carries
   * the connection's boundary. Roles Stacktape made before the account had the limits get it here first.
   */
  ensureRoleBoundary = async ({ roleName }: { roleName: string }) => {
    const boundary = this.#getPermissionsBoundary();
    if (!boundary) return;
    const role = await this.getRole({ roleName, throwErrorWhenRoleNotExists: true });
    if (role?.PermissionsBoundary?.PermissionsBoundaryArn === boundary) return;
    await this.#createClient()
      .send(new PutRolePermissionsBoundaryCommand({ RoleName: roleName, PermissionsBoundary: boundary }))
      .catch(this.#getErrorHandler(`Unable to set the permissions boundary of role ${roleName}.`));
  };

  getRole = async ({
    roleName,
    throwErrorWhenRoleNotExists
  }: {
    roleName: string;
    throwErrorWhenRoleNotExists?: boolean;
  }): Promise<GetRoleCommandOutput['Role']> => {
    try {
      const existingRole = await this.#createClient().send(new GetRoleCommand({ RoleName: roleName }));
      return existingRole.Role;
    } catch (error) {
      if (error instanceof NoSuchEntityException && !throwErrorWhenRoleNotExists) {
        this.#printer?.debug(`Role with name ${roleName} does NOT exist.`);
        return undefined;
      }
      throw error;
    }
  };

  addUserToRolePrincipals = async ({ userArn, roleName }: { userArn: string; roleName: string }) => {
    const errorHandler = this.#getErrorHandler(`Failed to add user ${userArn} to be a principal in role ${roleName}.`);
    await this.ensureRoleBoundary({ roleName }).catch(errorHandler);
    const role = await this.getRole({ roleName, throwErrorWhenRoleNotExists: true }).catch(errorHandler);
    const { AssumeRolePolicyDocument } = requireAwsField(role, 'Role');
    const parsedAssumeRolePolicy = JSON.parse(
      decodeURIComponent(requireAwsField(AssumeRolePolicyDocument, 'AssumeRolePolicyDocument'))
    );
    const rolePolicyAlreadyHasStatementForThisUser = parsedAssumeRolePolicy.Statement.find(
      ({ Principal }) => Principal?.AWS === userArn
    );
    if (rolePolicyAlreadyHasStatementForThisUser) {
      this.#printer?.debug(`User ${userArn} is already principal for the role ${roleName}.`);
      return;
    }
    parsedAssumeRolePolicy.Statement.push({
      Effect: 'Allow',
      Principal: { AWS: userArn },
      Action: 'sts:AssumeRole'
    });

    return this.#createClient()
      .send(
        new UpdateAssumeRolePolicyCommand({
          PolicyDocument: JSON.stringify(parsedAssumeRolePolicy),
          RoleName: roleName
        })
      )
      .catch(async (error) => {
        if (
          error instanceof MalformedPolicyDocumentException &&
          `${error}`.includes('Invalid principal in policy') &&
          !`${error}`.includes(userArn)
        ) {
          const malformedPrincipalIndex = parsedAssumeRolePolicy.Statement.findIndex(
            ({ Principal }) => Principal.AWS && `${error}`.includes(Principal.AWS)
          );
          if (malformedPrincipalIndex !== -1) {
            parsedAssumeRolePolicy.Statement.splice(malformedPrincipalIndex, 1);
            await this.#createClient()
              .send(
                new UpdateAssumeRolePolicyCommand({
                  PolicyDocument: JSON.stringify(parsedAssumeRolePolicy),
                  RoleName: roleName
                })
              )
              .catch(errorHandler);
            return;
          }
        }
        errorHandler(error as Error);
      });
  };

  /**
   * Whether the IAM policies of `principalArn` (a user or role) allow `action` on `resourceArn`, as the policy simulator
   * evaluates them: identity policies, permissions boundaries and organization policies, not the resource's own policy.
   * The simulator gets no request context, so it also lists the condition keys it had no value for; with any, its
   * decision may differ from the real request's. Throws when the caller may not use the simulator.
   */
  simulatePrincipalPolicy = async ({
    principalArn,
    action,
    resourceArn
  }: {
    principalArn: string;
    action: string;
    resourceArn: string;
  }): Promise<
    { decision: 'allowed' | 'explicitDeny' | 'implicitDeny'; missingContextValues: string[] } | undefined
  > => {
    const { EvaluationResults } = await this.#createClient().send(
      new SimulatePrincipalPolicyCommand({
        PolicySourceArn: principalArn,
        ActionNames: [action],
        ResourceArns: [resourceArn]
      })
    );
    const result = EvaluationResults?.[0];
    const decision = result?.EvalDecision;
    if (decision !== 'allowed' && decision !== 'explicitDeny' && decision !== 'implicitDeny') return undefined;
    const missingContextValues = [
      ...(result?.MissingContextValues ?? []),
      ...(result?.ResourceSpecificResults ?? []).flatMap(({ MissingContextValues }) => MissingContextValues ?? [])
    ];
    return { decision, missingContextValues: [...new Set(missingContextValues)] };
  };

  /**
   * Adds a statement to a role's trust policy unless an equal one is there, and tells whether it changed the policy.
   * AWS accepts a changed trust only after a while.
   */
  addAssumeRolePolicyStatement = async ({
    roleName,
    statement
  }: {
    roleName: string;
    statement: DeveloperTrustStatement;
  }): Promise<boolean> => {
    const errorHandler = this.#getErrorHandler(`Failed to update the trust policy of role ${roleName}.`);
    await this.ensureRoleBoundary({ roleName }).catch(errorHandler);
    const role = await this.getRole({ roleName, throwErrorWhenRoleNotExists: true }).catch(errorHandler);
    const policy = JSON.parse(
      decodeURIComponent(
        requireAwsField(requireAwsField(role, 'Role').AssumeRolePolicyDocument, 'AssumeRolePolicyDocument')
      )
    );
    const statements: unknown[] = [policy.Statement ?? []].flat();
    if (statements.some((existing) => isSameDeveloperTrustStatement(existing, statement))) return false;
    policy.Statement = [...statements, statement];
    await this.#createClient()
      .send(new UpdateAssumeRolePolicyCommand({ PolicyDocument: JSON.stringify(policy), RoleName: roleName }))
      .catch(errorHandler);
    return true;
  };

  createRole = async ({
    roleName,
    assumeRolePolicyDocument,
    description,
    maxSessionDuration
  }: {
    roleName: string;
    assumeRolePolicyDocument: Record<string, unknown>;
    description?: string;
    maxSessionDuration?: number;
  }) => {
    const errorHandler = this.#getErrorHandler(`Unable to create role ${roleName}.`);
    const commandOutput = await this.#createClient()
      .send(
        new CreateRoleCommand({
          RoleName: roleName,
          AssumeRolePolicyDocument: JSON.stringify(assumeRolePolicyDocument),
          Description: description,
          MaxSessionDuration: maxSessionDuration,
          PermissionsBoundary: this.#getPermissionsBoundary()
        })
      )
      .catch(errorHandler);
    await waitUntilRoleExists(
      { client: this.#createClient(), maxWaitTime: 60 },
      { RoleName: requireAwsField(commandOutput.Role, 'Role').RoleName }
    );
    return commandOutput.Role;
  };

  updateRoleAssumePolicy = async ({
    roleName,
    assumeRolePolicyDocument
  }: {
    roleName: string;
    assumeRolePolicyDocument: Record<string, unknown>;
  }) => {
    const errorHandler = this.#getErrorHandler(`Unable to update role ${roleName} assume policy.`);
    await this.ensureRoleBoundary({ roleName }).catch(errorHandler);
    return this.#createClient()
      .send(
        new UpdateAssumeRolePolicyCommand({
          RoleName: roleName,
          PolicyDocument: JSON.stringify(assumeRolePolicyDocument)
        })
      )
      .catch(errorHandler);
  };

  attachManagedPolicyToRole = async ({ roleName, policyArn }: { roleName: string; policyArn: string }) => {
    const errorHandler = this.#getErrorHandler(`Unable to add policy ${policyArn} to role ${roleName}.`);
    await this.ensureRoleBoundary({ roleName }).catch(errorHandler);
    await this.#createClient()
      .send(new AttachRolePolicyCommand({ RoleName: roleName, PolicyArn: policyArn }))
      .catch(errorHandler);
  };

  reconcileInlineRolePolicies = async ({
    roleName,
    desiredPolicies
  }: {
    roleName: string;
    desiredPolicies: Policy[];
  }) => {
    const errorHandler = this.#getErrorHandler(`Failed to modify role policies of role ${roleName}.`);
    await this.ensureRoleBoundary({ roleName }).catch(errorHandler);
    const currentPolicyNames = await this.listInlineRolePolicies({ roleName });
    const policiesToBeDeleted = currentPolicyNames.filter(
      (currentlyIncludedPolicy) => !desiredPolicies.some(({ PolicyName }) => PolicyName === currentlyIncludedPolicy)
    );
    await Promise.all(
      desiredPolicies.map((policyConfig) =>
        this.#createClient().send(
          new PutRolePolicyCommand({
            PolicyName: valueText(policyConfig.PolicyName),
            PolicyDocument: JSON.stringify(policyConfig.PolicyDocument),
            RoleName: roleName
          })
        )
      )
    ).catch(errorHandler);

    if (policiesToBeDeleted.length) {
      await Promise.all(
        policiesToBeDeleted.map((PolicyName) =>
          this.#createClient().send(new DeleteRolePolicyCommand({ PolicyName, RoleName: roleName }))
        )
      ).catch(errorHandler);
    }
  };

  listInlineRolePolicies = async ({ roleName }: { roleName: string }) => {
    const errorHandler = this.#getErrorHandler(`Failed to list role policies of role ${roleName}.`);
    const allPolicies: string[][] = [];
    let { Marker, PolicyNames } = await this.#createClient()
      .send(new ListRolePoliciesCommand({ RoleName: roleName }))
      .catch(errorHandler);
    allPolicies.push(PolicyNames || []);
    while (Marker) {
      ({ Marker, PolicyNames } = await this.#createClient()
        .send(new ListRolePoliciesCommand({ RoleName: roleName, Marker }))
        .catch(errorHandler));
      allPolicies.push(PolicyNames || []);
    }
    return allPolicies.flat();
  };
}

export const getAssumeRolePolicyDocumentForFunctionRole = () => ({
  Statement: [
    {
      Effect: 'Allow',
      Principal: {
        Service: ['lambda.amazonaws.com', 'edgelambda.amazonaws.com']
      },
      Action: 'sts:AssumeRole'
    }
  ],
  Version: '2012-10-17'
});

export type DeveloperTrustStatement = {
  Effect: 'Allow';
  Principal: { AWS: string };
  Action: 'sts:AssumeRole';
  Condition: { ArnLike: { 'aws:PrincipalArn': string[] } };
};

/**
 * A trust policy statement that lets one developer assume a role: the account root as principal, limited by
 * `aws:PrincipalArn` to the developer's IAM user or to the role of their session, under any path (role names are unique
 * in an account). For credentials of a Stacktape-connected account, AWS accepted this statement within 21 s, and one
 * that names the role as principal only after 95 to 300 s. Undefined for identities that a trust policy cannot name
 * this way, such as federated users and the root user.
 */
export const getDeveloperTrustStatement = (identityArn: string): DeveloperTrustStatement | undefined => {
  const user = identityArn.match(/^arn:([\w-]+):iam::(\d+):user\//);
  const role = identityArn.match(/^arn:([\w-]+):sts::(\d+):assumed-role\/([^/]+)\//);
  const [, partition, accountId] = user ?? role ?? [];
  if (!partition || !accountId) return undefined;
  const roleArn = (path: string) => `arn:${partition}:iam::${accountId}:role/${path}${role![3]}`;
  return {
    Effect: 'Allow',
    Principal: { AWS: `arn:${partition}:iam::${accountId}:root` },
    Action: 'sts:AssumeRole',
    Condition: { ArnLike: { 'aws:PrincipalArn': user ? [identityArn] : [roleArn(''), roleArn('*/')] } }
  };
};

/** IAM may return a one-element list as a string, so the comparison ignores that and the order of the ARNs. */
const isSameDeveloperTrustStatement = (existing: unknown, statement: DeveloperTrustStatement): boolean => {
  const canonical = (value: unknown) =>
    JSON.stringify({
      effect: valueAtPath(value, 'Effect'),
      principal: [valueAtPath(value, 'Principal', 'AWS')].flat(),
      action: [valueAtPath(value, 'Action')].flat(),
      principalArns: [valueAtPath(value, 'Condition', 'ArnLike', 'aws:PrincipalArn')]
        .flat()
        .sort((left, right) => compareCodeUnits(String(left), String(right)))
    });
  return canonical(existing) === canonical(statement);
};
