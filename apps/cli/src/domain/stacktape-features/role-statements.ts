import type { Intrinsic } from '@stacktape/cloudformation/intrinsics';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { StpIamRoleStatement } from '@stacktape/config/shared';
import { getAtt, ref, sub } from '@stacktape/cloudformation/intrinsics';
import { tagNames } from '@stacktape/naming/tag-names';

/**
 * The only ways to give a permission to an internal workflow or to the stage check.
 *
 * These functions run inside customers' AWS accounts and change their resources, so a workflow's role may change only
 * what its own stack owns, and the stage check's role may change nothing. Every statement of those roles is built with
 * one of the functions below. Synthesis refuses any other statement (`assertStackScopedStatements`), so a hand-written
 * `Resource: '*'` cannot slip in.
 *
 * - `allowOnStackResources`: named resources of this stack's template. Use this whenever the resource is in the
 *   template.
 * - `allowOnResourcesTaggedWithStack`: resources that carry this stack's `stp:stack-name` tag. For resources that are
 *   created at run time or that AWS names itself. It works only for actions that support the `aws:ResourceTag`
 *   condition key: check the service's IAM reference, and prove it in the feature's real-AWS scenario.
 * - `allowReadOnly`: reads that IAM cannot limit to a resource, such as CloudWatch metrics.
 * - `allowCostMetrics`: writing the `Stacktape/Cost` CloudWatch metrics.
 */

/** A resource of this stack's template, as IAM names it. */
export type StackResourceArn = { cfLogicalNames: string[]; arn: Intrinsic };

const SUB_REFERENCE = /\$\{([^}!][^}]*)\}/g;

export const stackResource = {
  /** `Fn::GetAtt` of a resource's ARN attribute. */
  arnAttribute: (cfLogicalName: string, attribute = 'Arn'): StackResourceArn => ({
    cfLogicalNames: [cfLogicalName],
    arn: getAtt(cfLogicalName, attribute)
  }),
  /** For a resource whose `Ref` is its ARN, such as an ECS service or an SNS topic. */
  ref: (cfLogicalName: string): StackResourceArn => ({ cfLogicalNames: [cfLogicalName], arn: ref(cfLogicalName) }),
  /**
   * An ARN written as an `Fn::Sub` text that names at least one resource of the template, for example
   * `arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MyDatabaseDbInstance}`.
   */
  arnFromTemplate: (template: string): StackResourceArn => {
    const cfLogicalNames = [...template.matchAll(SUB_REFERENCE)]
      .map(([, reference]) => reference!.split('.')[0]!)
      .filter((name) => !name.startsWith('AWS::'));
    if (!cfLogicalNames.length) {
      throw new Error(
        `"${template}" does not name a resource of the stack. Refer to one as \${LogicalId} or \${LogicalId.Attribute}.`
      );
    }
    return { cfLogicalNames, arn: sub(template) };
  }
};

type ScopedStatement = StpIamRoleStatement & { Condition?: Record<string, Record<string, unknown>> };

/** What each statement built here refers to. Kept beside the statement, so the statement itself stays plain IAM. */
const builtStatements = new WeakMap<
  object,
  { kind: 'stack-resources' | 'tagged' | 'read-only' | 'metrics'; cfLogicalNames: string[] }
>();

const READ_ONLY_ACTION =
  /^[a-z0-9-]+:(Get|List|Describe|BatchGet|Query|Scan|Lookup|Search|Select|Head|Filter)[A-Za-z0-9]*$/;

const assertSpecificActions = (actions: string[]) => {
  const wildcard = actions.find((action) => action.includes('*'));
  if (wildcard || !actions.length) {
    throw new Error(`Name each action. "${wildcard ?? ''}" is a wildcard.`);
  }
};

export const allowOnStackResources = ({
  actions,
  resources
}: {
  actions: string[];
  resources: StackResourceArn[];
}): StpIamRoleStatement => {
  assertSpecificActions(actions);
  if (!resources.length) throw new Error('Name at least one resource of the stack.');
  const statement: ScopedStatement = {
    Effect: 'Allow',
    Action: actions,
    Resource: resources.map(({ arn }) => arn) as unknown as string[]
  };
  builtStatements.set(statement, {
    kind: 'stack-resources',
    cfLogicalNames: resources.flatMap(({ cfLogicalNames }) => cfLogicalNames)
  });
  return statement;
};

export const allowOnResourcesTaggedWithStack = ({
  actions,
  resourceArnPatterns,
  stackName
}: {
  actions: string[];
  /** ARN patterns in this account and region, as `Fn::Sub` text, for example `arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:*`. */
  resourceArnPatterns: string[];
  stackName: string;
}): StpIamRoleStatement => {
  assertSpecificActions(actions);
  const unbound = resourceArnPatterns.find(
    (pattern) => !pattern.includes('${AWS::AccountId}') || !pattern.includes('${AWS::Region}')
  );
  if (unbound || !resourceArnPatterns.length) {
    throw new Error(
      `"${unbound ?? ''}" must name this account and region with \${AWS::AccountId} and \${AWS::Region}.`
    );
  }
  const statement: ScopedStatement = {
    Effect: 'Allow',
    Action: actions,
    Resource: resourceArnPatterns.map((pattern) => sub(pattern)) as unknown as string[],
    Condition: { StringEquals: { [`aws:ResourceTag/${tagNames.stackName()}`]: stackName } }
  };
  builtStatements.set(statement, { kind: 'tagged', cfLogicalNames: [] });
  return statement;
};

export const allowReadOnly = ({
  actions,
  resources = ['*']
}: {
  actions: string[];
  resources?: (string | Intrinsic)[];
}): StpIamRoleStatement => {
  assertSpecificActions(actions);
  const changing = actions.find((action) => !READ_ONLY_ACTION.test(action));
  if (changing)
    throw new Error(`"${changing}" is not a read. Use allowOnStackResources for an action that changes something.`);
  const statement: ScopedStatement = { Effect: 'Allow', Action: actions, Resource: resources as unknown as string[] };
  builtStatements.set(statement, { kind: 'read-only', cfLogicalNames: [] });
  return statement;
};

/** The namespace of the metrics the checks and workflows write in the customer's account. */
export const COST_METRIC_NAMESPACE = 'Stacktape/Cost';

export const allowCostMetrics = (): StpIamRoleStatement => {
  const statement: ScopedStatement = {
    Effect: 'Allow',
    Action: ['cloudwatch:PutMetricData'],
    Resource: ['*'],
    Condition: { StringEquals: { 'cloudwatch:namespace': COST_METRIC_NAMESPACE } }
  };
  builtStatements.set(statement, { kind: 'metrics', cfLogicalNames: [] });
  return statement;
};

/**
 * Refuses a statement that was not built here, a statement of a kind the role may not have, and a statement that names
 * a resource missing from the template. `readOnly` is for the stage check, which may read and never change.
 */
export const assertStackScopedStatements = ({
  owner,
  statements,
  template,
  readOnly = false
}: {
  /** Named in the error, for example `the stage-power workflow`. */
  owner: string;
  statements: StpIamRoleStatement[];
  template: Pick<CloudFormationTemplate, 'Resources'>;
  readOnly?: boolean;
}) => {
  for (const statement of statements) {
    const built = builtStatements.get(statement);
    if (!built) {
      throw new Error(
        `A role statement of ${owner} was not built with the functions in stacktape-features/role-statements.ts, so nothing checks that it stays inside the stack.`
      );
    }
    if (readOnly && built.kind !== 'read-only' && built.kind !== 'metrics') {
      throw new Error(`${owner} may only read. Its role cannot have a statement that changes a resource.`);
    }
    const missing = built.cfLogicalNames.find((cfLogicalName) => !template.Resources?.[cfLogicalName]);
    if (missing) {
      throw new Error(
        `A role statement of ${owner} names ${missing}, which is not a resource of this stack's template.`
      );
    }
  }
};
