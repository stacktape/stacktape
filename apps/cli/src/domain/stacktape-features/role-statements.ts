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
 * A stack must not reach a resource of another stack in the same account, also when the other stack's name starts with
 * this one's (`app-prod` and `app-prod-eu`). That is why nothing here accepts a name pattern:
 *
 * - `allowOnStackResources`: exact ARNs of resources in this stack's template, as CloudFormation resolves them. Use
 *   this whenever the resource is in the template.
 * - `allowOnResourcesTaggedWithStack`: resources that carry exactly this stack's `stp:stack-name` tag. For resources
 *   whose ARN the template cannot name. Only for the actions in `TAG_CONDITION_ACTIONS`: an action that ignores the
 *   condition key would be allowed on every resource the pattern matches.
 * - `allowUnscopedActions`: actions that AWS cannot limit to a resource at all, from a reviewed list. The workflow
 *   checks the target itself (`assertOwnedResource` in `helper-lambdas/stage-runtime/owned-resources.ts`).
 * - `allowReadOnly`: reads from a reviewed list, none of which returns a secret, a credential or environment values.
 * - `allowCostMetrics`: writing the `Stacktape/Cost` CloudWatch metrics.
 */

/** A resource of this stack's template, as IAM names it. Made only by `stackResource`. */
export type StackResourceArn = { cfLogicalNames: string[]; arn: Intrinsic };

const SUB_REFERENCE = /\$\{([^}!][^}]*)\}/g;

/** The resources `stackResource` made. An object that only has the same shape is refused. */
const builtResources = new WeakSet<object>();
const built = (resource: StackResourceArn): StackResourceArn => {
  builtResources.add(resource);
  return resource;
};
/** Patterns `stackResource.denyPatternFromTemplate` made: only a deny takes them. */
const denyPatterns = new WeakSet<object>();
const logicalNamesIn = (template: string) =>
  [...template.matchAll(SUB_REFERENCE)]
    .map(([, reference]) => reference!.split('.')[0]!)
    .filter((name) => !name.startsWith('AWS::'));

export const stackResource = {
  /** `Fn::GetAtt` of a resource's ARN attribute: the exact ARN, whatever the resource is called. */
  arnAttribute: (cfLogicalName: string, attribute = 'Arn'): StackResourceArn =>
    built({ cfLogicalNames: [cfLogicalName], arn: getAtt(cfLogicalName, attribute) }),
  /** For a resource whose `Ref` is its ARN, such as an ECS service or an SNS topic. */
  ref: (cfLogicalName: string): StackResourceArn => built({ cfLogicalNames: [cfLogicalName], arn: ref(cfLogicalName) }),
  /**
   * An ARN written as an `Fn::Sub` text that names at least one resource of the template, for example
   * `arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MyDatabaseDbInstance}`.
   *
   * No wildcard anywhere: `db:${MyDatabaseDbInstance}*` would also match the database of a stack whose name starts
   * with this stack's name.
   */
  arnFromTemplate: (template: string): StackResourceArn => {
    if (/[*?]/u.test(template)) {
      throw new Error(
        `"${template}" contains a wildcard. An ARN of a stack's resource is written out in full: a pattern can also match a resource of another stack.`
      );
    }
    const cfLogicalNames = [...template.matchAll(SUB_REFERENCE)]
      .map(([, reference]) => reference!.split('.')[0]!)
      .filter((name) => !name.startsWith('AWS::'));
    if (!cfLogicalNames.length) {
      throw new Error(
        `"${template}" does not name a resource of the stack. Refer to one as \${LogicalId} or \${LogicalId.Attribute}.`
      );
    }
    return built({ cfLogicalNames, arn: sub(template) });
  },
  /**
   * For a deny only: a pattern from a resource of the template, such as `db:${MyDatabaseDbInstance}-old*` for the
   * previous instance a resize kept. A pattern that also matches another stack's resource only takes rights away, so a
   * deny may use one. No allow accepts it.
   */
  denyPatternFromTemplate: (template: string): StackResourceArn => {
    if (!logicalNamesIn(template).length) {
      throw new Error(`"${template}" does not name a resource of the stack. Refer to one as \${LogicalId}.`);
    }
    const resource = { cfLogicalNames: logicalNamesIn(template), arn: sub(template) };
    denyPatterns.add(resource);
    return resource;
  },
  /**
   * Everything inside one resource of the template, for resources whose own IDs only AWS knows, such as the tasks of
   * an ECS cluster: `arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task/${ApiEcsCluster}/` gives
   * `task/<the cluster's name>/*`.
   *
   * The text must end with a reference and a `/`. The reference resolves to the resource's whole name, and the `/`
   * ends it, so the wildcard after it cannot reach a resource of a stack whose name starts with this stack's name.
   */
  childrenOf: (template: string): StackResourceArn => {
    if (!/\$\{[^}!][^}]*\}\/$/u.test(template)) {
      throw new Error(`"${template}" must end with a reference to a resource of the stack and a "/".`);
    }
    const parent = stackResource.arnFromTemplate(template);
    return built({ cfLogicalNames: parent.cfLogicalNames, arn: sub(`${template}*`) });
  }
};

type ScopedStatement = StpIamRoleStatement & { Condition?: Record<string, Record<string, unknown>> };

/** What each statement built here refers to. Kept beside the statement, so the statement itself stays plain IAM. */
const builtStatements = new WeakMap<
  object,
  {
    kind: 'stack-resources' | 'tagged' | 'tagging-tagged' | 'deny' | 'unscoped' | 'read-only' | 'metrics';
    cfLogicalNames: string[];
  }
>();

const assertSpecificActions = (actions: string[]) => {
  const wildcard = actions.find((action) => action.includes('*'));
  if (wildcard || !actions.length) {
    throw new Error(`Name each action. "${wildcard ?? ''}" is a wildcard.`);
  }
};

/** An action that sets or removes tags, under any of the names AWS services give it. */
const isTaggingAction = (action: string) =>
  /:(Tag|Untag|AddTags|RemoveTags|CreateTags|DeleteTags|ChangeTags)/u.test(action) || /Tagging$/u.test(action);

/**
 * The tags that say which stack a resource belongs to. A role that could set them could put this stack's name on a
 * resource of another stack, or take a resource of its own stack away from the checks that rely on them.
 */
const OWNERSHIP_TAG_KEY_PATTERNS = [`${tagNames.stackName().split(':')[0]}:*`, 'aws:*'];

export const allowOnStackResources = ({
  actions,
  resources
}: {
  actions: string[];
  resources: StackResourceArn[];
}): StpIamRoleStatement => {
  assertSpecificActions(actions);
  if (!resources.length) throw new Error('Name at least one resource of the stack.');
  if (resources.some((resource) => !builtResources.has(resource))) {
    throw new Error(
      'Name each resource with stackResource.arnAttribute, stackResource.ref or stackResource.arnFromTemplate.'
    );
  }
  const tagging = actions.filter(isTaggingAction);
  if (tagging.length && tagging.length !== actions.length) {
    throw new Error(
      `Give ${tagging.join(', ')} its own statement. A tagging statement gets a condition on the tag keys, which other actions do not send.`
    );
  }
  const statement: ScopedStatement = {
    Effect: 'Allow',
    Action: actions,
    Resource: resources.map(({ arn }) => arn) as unknown as string[],
    // The role may set its own tags on the stack's resources, and never the ones that say whose a resource is.
    ...(tagging.length && {
      Condition: { 'ForAllValues:StringNotLike': { 'aws:TagKeys': OWNERSHIP_TAG_KEY_PATTERNS } }
    })
  };
  builtStatements.set(statement, {
    kind: 'stack-resources',
    cfLogicalNames: resources.flatMap(({ cfLogicalNames }) => cfLogicalNames)
  });
  return statement;
};

const LOG_GROUP_ARN = 'arn:${AWS::Partition}:logs:${AWS::Region}:${AWS::AccountId}:log-group:';
/** Where RDS sends an instance's logs: `/aws/rds/instance/<instance identifier>/<log type>`. */
export const RDS_INSTANCE_LOG_GROUP_PREFIX = '/aws/rds/instance/';

/**
 * Deleting the log groups RDS created for the instances a database resize removed: AWS names the Blue/Green copy
 * `<instance>-green-<random>` and the previous instance `<instance>-oldN`, so their log groups are
 * `/aws/rds/instance/<instance>-green-…/…` and `/aws/rds/instance/<instance>-old…/…`. AWS chooses those names and
 * RDS creates the log groups without tags, so neither an exact ARN nor a tag condition can name them: this is the one
 * allow that takes a pattern.
 *
 * Each pattern starts with the whole identifier of one of the stack's instances, from the template, and continues with
 * `-old` or `-green-`. It never matches that instance's own log groups (`<instance>/…`). It reaches another stack's
 * log group only when that stack's instance is named exactly this instance plus `-old…` or `-green-…` (stack `app-db`
 * with a database `old1`, next to stack `app` with a database `db`). The workflow deletes a log group only when RDS
 * has no instance of its name (`deleteRemovedInstanceLogGroups` in `src/domain/database-resize/blue-green.ts`), and
 * `denyLogGroupsOfStackInstances` keeps the stack's other databases out of reach.
 */
export const allowDeletingLogGroupsOfRemovedRdsInstances = ({
  instanceLogicalIds
}: {
  instanceLogicalIds: string[];
}): StpIamRoleStatement => {
  if (!instanceLogicalIds.length) throw new Error('Name at least one RDS instance of the stack.');
  const statement: ScopedStatement = {
    Effect: 'Allow',
    Action: ['logs:DeleteLogGroup'],
    Resource: instanceLogicalIds.flatMap((logicalId) =>
      ['-old*', '-green-*'].map((suffix) =>
        sub(`${LOG_GROUP_ARN}${RDS_INSTANCE_LOG_GROUP_PREFIX}\${${logicalId}}${suffix}`)
      )
    ) as unknown as string[]
  };
  builtStatements.set(statement, { kind: 'stack-resources', cfLogicalNames: instanceLogicalIds });
  return statement;
};

/** The log groups of the stack's RDS instances, for a deny: `/aws/rds/instance/<instance>/…`. */
export const denyLogGroupsOfStackInstances = ({
  instanceLogicalIds
}: {
  instanceLogicalIds: string[];
}): StpIamRoleStatement =>
  denyOnStackResources({
    actions: ['logs:DeleteLogGroup'],
    resources: instanceLogicalIds.map((logicalId) =>
      stackResource.denyPatternFromTemplate(`${LOG_GROUP_ARN}${RDS_INSTANCE_LOG_GROUP_PREFIX}\${${logicalId}}/*`)
    )
  });

/**
 * The actions that were shown, on real AWS, to honour the `aws:ResourceTag` condition key: allowed on a resource with
 * this stack's tag, refused on the same kind of resource of a stack whose name starts with this stack's name.
 *
 * To add an action: check the service's page in the AWS Service Authorization Reference (the action's resource type
 * must list `aws:ResourceTag/${TagKey}`), add it here, and prove both halves in your feature's real-AWS scenario. An
 * action that ignores the key is allowed on everything the ARN pattern matches, which is every stack in the account.
 */
export const TAG_CONDITION_ACTIONS: readonly string[] = [
  // Proven by `scripts/real-aws/stage-features-canary.ts` (the example workflow's `loop-setting` call).
  'lambda:PutFunctionRecursionConfig',
  // Proven by `scripts/real-aws/stage-sleep-canary.ts` (each stack's workflow is refused on the other stack's scaling
  // target, also where the other stack's name starts with its own) and by `scripts/real-aws/scalable-target-tag-canary.ts`.
  'application-autoscaling:RegisterScalableTarget',
  // Proven by `scripts/real-aws/stage-sleep-canary.ts`: refused on the other stack's instance group.
  'autoscaling:UpdateAutoScalingGroup',
  // Proven by `scripts/real-aws/database-auto-resize-canary.ts`: a Blue/Green resize of the stack's own database by the
  // workflow's role, and every one of these refused for the role of a stack whose name starts with the first one's.
  // AWS evaluates the copy it creates (`db:*`) by the source's tags, which it copies. `autoResize` (`database-resize`).
  'rds:CreateBlueGreenDeployment',
  'rds:CreateDBInstanceReadReplica',
  'rds:PromoteReadReplica',
  'rds:SwitchoverBlueGreenDeployment',
  'rds:DeleteBlueGreenDeployment',
  'rds:ModifyDBInstance',
  'rds:DeleteDBInstance',
  'rds:CreateDBInstance',
  'rds:FailoverDBCluster'
];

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
  const tagging = actions.find(isTaggingAction);
  if (tagging) {
    throw new Error(
      `"${tagging}" changes tags. A role that is trusted by a tag must not be able to set it: use allowOnStackResources for a resource of the template.`
    );
  }
  const unproven = actions.find((action) => !TAG_CONDITION_ACTIONS.includes(action));
  if (unproven) {
    throw new Error(
      `"${unproven}" is not in TAG_CONDITION_ACTIONS. Add it there once your real-AWS scenario shows that AWS refuses it on a resource with another stack's tag.`
    );
  }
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
    // Equal, not "like": "app-prod" never matches the tag of "app-prod-eu".
    Condition: { StringEquals: { [`aws:ResourceTag/${tagNames.stackName()}`]: stackName } }
  };
  builtStatements.set(statement, { kind: 'tagged', cfLogicalNames: [] });
  return statement;
};

/**
 * Tagging actions that were shown on real AWS to honour the tag conditions below (both halves: allowed on this stack's
 * resources, refused with another stack's name). `scripts/real-aws/database-auto-resize-canary.ts` (`autoResize`).
 */
export const TAGGING_ACTIONS_BY_TAG_CONDITION: readonly string[] = ['rds:AddTagsToResource'];

const OWNERSHIP_TAG_KEYS = [tagNames.stackName(), tagNames.globallyUniqueStackHash()];

const assertTaggingByTag = (actions: string[], resourceArnPatterns: string[]) => {
  assertSpecificActions(actions);
  const unproven = actions.find((action) => !TAGGING_ACTIONS_BY_TAG_CONDITION.includes(action));
  if (unproven) throw new Error(`"${unproven}" is not in TAGGING_ACTIONS_BY_TAG_CONDITION.`);
  const unbound = resourceArnPatterns.find(
    (pattern) => !pattern.includes('${AWS::AccountId}') || !pattern.includes('${AWS::Region}')
  );
  if (unbound || !resourceArnPatterns.length) {
    throw new Error(
      `"${unbound ?? ''}" must name this account and region with \${AWS::AccountId} and \${AWS::Region}.`
    );
  }
};

/**
 * A tagging action on resources that carry exactly this stack's `stp:stack-name` tag. The tags that say whose a
 * resource is (`stp:stack-name`, `stp:globally-unique-stack-hash`) may be set only to this stack's own values, so the
 * role can neither move a resource to another stack nor take one away from this one. `aws:` tags cannot be set at all.
 *
 * At creation AWS takes the tags of the request as the new resource's tags, so this also lets a call create a resource
 * (a Blue/Green deployment) tagged with this stack's name, and nothing else. For the database resize, which marks what
 * it created or retired with `stp:database-resize`.
 */
export const allowTaggingOfResourcesTaggedWithStack = ({
  actions,
  resourceArnPatterns,
  stackName,
  globallyUniqueStackHash
}: {
  actions: string[];
  resourceArnPatterns: string[];
  stackName: string;
  globallyUniqueStackHash: string;
}): StpIamRoleStatement => {
  assertTaggingByTag(actions, resourceArnPatterns);
  const statement: ScopedStatement = {
    Effect: 'Allow',
    Action: actions,
    Resource: resourceArnPatterns.map((pattern) => sub(pattern)) as unknown as string[],
    Condition: {
      StringEquals: { [`aws:ResourceTag/${tagNames.stackName()}`]: stackName },
      StringEqualsIfExists: {
        [`aws:RequestTag/${OWNERSHIP_TAG_KEYS[0]}`]: stackName,
        [`aws:RequestTag/${OWNERSHIP_TAG_KEYS[1]}`]: globallyUniqueStackHash
      }
    }
  };
  builtStatements.set(statement, { kind: 'tagging-tagged', cfLogicalNames: [] });
  return statement;
};

/**
 * The tags a copy inherits from its source when AWS creates it (`rds:TagsFromRequest` false), on copies of resources
 * that carry this stack's tag. AWS copies a database's tags to the instances of a Blue/Green deployment; the role may
 * not pass any tag of its own this way.
 */
export const allowTagsInheritedFromStackResources = ({
  actions,
  resourceArnPatterns,
  stackName
}: {
  actions: string[];
  resourceArnPatterns: string[];
  stackName: string;
}): StpIamRoleStatement => {
  assertTaggingByTag(actions, resourceArnPatterns);
  const statement: ScopedStatement = {
    Effect: 'Allow',
    Action: actions,
    Resource: resourceArnPatterns.map((pattern) => sub(pattern)) as unknown as string[],
    Condition: {
      Bool: { 'rds:TagsFromRequest': 'false' },
      StringEquals: { [`aws:ResourceTag/${tagNames.stackName()}`]: stackName }
    }
  };
  builtStatements.set(statement, { kind: 'tagging-tagged', cfLogicalNames: [] });
  return statement;
};

/**
 * An explicit deny on resources of this stack's template. A deny wins over every allow, also one by tag: the database
 * resize may delete what carries the stack's tag, and never the stack's databases themselves.
 */
export const denyOnStackResources = ({
  actions,
  resources
}: {
  actions: string[];
  resources: StackResourceArn[];
}): StpIamRoleStatement => {
  assertSpecificActions(actions);
  if (!resources.length) throw new Error('Name at least one resource of the stack.');
  if (resources.some((resource) => !builtResources.has(resource) && !denyPatterns.has(resource))) {
    throw new Error(
      'Name each resource with stackResource.arnAttribute, stackResource.ref, stackResource.arnFromTemplate or stackResource.denyPatternFromTemplate.'
    );
  }
  const statement: ScopedStatement = {
    Effect: 'Deny',
    Action: actions,
    Resource: resources.map(({ arn }) => arn) as unknown as string[]
  };
  builtStatements.set(statement, {
    kind: 'deny',
    cfLogicalNames: resources.flatMap(({ cfLogicalNames }) => cfLogicalNames)
  });
  return statement;
};

/**
 * Actions for which AWS has no resource-level permission and no tag condition: IAM can only allow them on every
 * resource of the account. Empty until a feature needs one.
 *
 * To add an action: confirm in the AWS Service Authorization Reference that its resource type column is empty, add it
 * here with a comment that says so, and make the workflow call `assertOwnedResource` right before every call of it, with
 * the identifiers the deploy wrote to the feature's settings. Prefer another API that does support a resource.
 */
export const ACTIONS_WITHOUT_RESOURCE_LEVEL_PERMISSIONS: readonly string[] = [];

export const allowUnscopedActions = ({ actions }: { actions: string[] }): StpIamRoleStatement => {
  assertSpecificActions(actions);
  const unlisted = actions.find((action) => !ACTIONS_WITHOUT_RESOURCE_LEVEL_PERMISSIONS.includes(action));
  if (unlisted) {
    throw new Error(
      `"${unlisted}" is not in ACTIONS_WITHOUT_RESOURCE_LEVEL_PERMISSIONS. Only an action that AWS cannot limit to a resource belongs there; for any other, use allowOnStackResources or allowOnResourcesTaggedWithStack.`
    );
  }
  const statement: ScopedStatement = { Effect: 'Allow', Action: actions, Resource: ['*'] };
  builtStatements.set(statement, { kind: 'unscoped', cfLogicalNames: [] });
  return statement;
};

/**
 * The reads a check or a workflow may be given on every resource of the account. A list, not a rule about names: many
 * actions that start with `Get` or `Describe` hand out a secret, a credential, a signed URL or environment values
 * (`secretsmanager:GetSecretValue`, `ssm:GetParameter`, `lambda:GetFunctionConfiguration`,
 * `ecs:DescribeTaskDefinition`, `ecr:GetAuthorizationToken`). None of those may ever be added here.
 *
 * To add an action: make sure its response holds only state, sizes, counts and metrics. A read on every resource of
 * the account also returns what belongs to other stacks, so nothing that carries another stack's data belongs here:
 * `events:ListTargetsByRule` returns the input and the headers a rule sends to its targets. For a read like that, name
 * the stack's own resource: `allowOnStackResources({ actions: ['events:ListTargetsByRule'], resources: [stackResource.arnAttribute(ruleLogicalId)] })`.
 */
export const READ_ONLY_ACTIONS: readonly string[] = [
  'application-autoscaling:DescribeScalableTargets',
  'application-autoscaling:DescribeScalingPolicies',
  'application-autoscaling:DescribeScheduledActions',
  'autoscaling:DescribeAutoScalingGroups',
  // Logical IDs, physical IDs, types and statuses of the stack's own resources. No parameter values and no outputs.
  'cloudformation:ListStackResources',
  'cloudwatch:GetMetricData',
  'cloudwatch:GetMetricStatistics',
  'cloudwatch:ListMetrics',
  'ecs:DescribeClusters',
  'ecs:DescribeServices',
  'ecs:ListServices',
  'ecs:ListTasks',
  'elasticache:DescribeCacheClusters',
  'elasticache:DescribeReplicationGroups',
  'elasticloadbalancing:DescribeListeners',
  'elasticloadbalancing:DescribeLoadBalancers',
  'elasticloadbalancing:DescribeRules',
  'elasticloadbalancing:DescribeTargetGroups',
  'elasticloadbalancing:DescribeTargetHealth',
  'events:DescribeRule',
  'lambda:GetEventSourceMapping',
  'lambda:GetFunctionConcurrency',
  'lambda:ListEventSourceMappings',
  // Names, retention and sizes of log groups; no log events. AWS has no resource type for it, so it is `*`. The
  // database resize finds the log groups of the instances it removed with it.
  'logs:DescribeLogGroups',
  // A Blue/Green deployment's status and members (the database resize).
  'rds:DescribeBlueGreenDeployments',
  'rds:DescribeDBClusters',
  'rds:DescribeDBInstances',
  // Which proxies an instance is a target of; the proxy's secret ARN, never the secret (the database resize).
  'rds:DescribeDBProxies',
  'rds:DescribeDBProxyTargets',
  'rds:DescribeOrderableDBInstanceOptions',
  'rds:DescribePendingMaintenanceActions',
  // Retention, message counts and the queue's settings; no message bodies (spend protection).
  'sqs:GetQueueAttributes'
];

export const allowReadOnly = ({
  actions,
  resources = ['*']
}: {
  actions: string[];
  resources?: (string | Intrinsic)[];
}): StpIamRoleStatement => {
  assertSpecificActions(actions);
  const unlisted = actions.find((action) => !READ_ONLY_ACTIONS.includes(action));
  if (unlisted) {
    throw new Error(
      `"${unlisted}" is not in READ_ONLY_ACTIONS. Add it there if it only reads state, sizes, counts or metrics. An action that returns a secret, a credential or environment values is never added; one that changes something goes through allowOnStackResources.`
    );
  }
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
    const made = builtStatements.get(statement);
    if (!made) {
      throw new Error(
        `A role statement of ${owner} was not built with the functions in stacktape-features/role-statements.ts, so nothing checks that it stays inside the stack.`
      );
    }
    if (readOnly && made.kind !== 'read-only' && made.kind !== 'metrics') {
      throw new Error(`${owner} may only read. Its role cannot have a statement that changes a resource.`);
    }
    const missing = made.cfLogicalNames.find((cfLogicalName) => !template.Resources?.[cfLogicalName]);
    if (missing) {
      throw new Error(
        `A role statement of ${owner} names ${missing}, which is not a resource of this stack's template.`
      );
    }
  }
};
