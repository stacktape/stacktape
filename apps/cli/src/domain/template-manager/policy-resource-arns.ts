import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { sub } from '@stacktape/cloudformation/intrinsics';
import { isRecord } from '@utils/misc';
import { getTemplateDependencies } from './template-dependencies';

type TemplateResource = CloudFormationTemplate['Resources'][string];

/**
 * Replaces `Fn::GetAtt: [<resource>, Arn]` in the `Resource` of the IAM statements of a role or an IAM policy with what
 * `arnOf` gives for that resource, with `insideFunctions` also inside other functions (`Fn::Join`). Returns the
 * resources it replaced: the role or policy no longer waits for them, so what uses it may have to.
 */
export const replaceArnsInPolicyStatements = (
  resource: TemplateResource,
  arnOf: (logicalName: string) => object | undefined,
  { insideFunctions }: { insideFunctions: boolean }
): Set<string> => {
  const replaced = new Set<string>();
  const replaceIn = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(replaceIn);
    if (!isRecord(value)) return value;
    const attribute = value['Fn::GetAtt'];
    if (attribute !== undefined) {
      const [logicalName, name] =
        typeof attribute === 'string' ? attribute.split('.') : ([attribute].flat() as unknown[]);
      if (typeof logicalName !== 'string' || name !== 'Arn') return value;
      const arn = arnOf(logicalName);
      if (!arn) return value;
      replaced.add(logicalName);
      return arn;
    }
    if (!insideFunctions) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceIn(item)]));
  };
  const replaceInDocument = (document: unknown) => {
    if (!isRecord(document) || !Array.isArray(document.Statement)) return;
    for (const statement of document.Statement) {
      if (isRecord(statement) && 'Resource' in statement) statement.Resource = replaceIn(statement.Resource);
    }
  };
  const properties: unknown = resource.Properties;
  if (!isRecord(properties)) return replaced;
  if (resource.Type === 'AWS::IAM::Role' && Array.isArray(properties.Policies)) {
    for (const policy of properties.Policies) if (isRecord(policy)) replaceInDocument(policy.PolicyDocument);
  }
  if (resource.Type === 'AWS::IAM::Policy' || resource.Type === 'AWS::IAM::ManagedPolicy') {
    replaceInDocument(properties.PolicyDocument);
  }
  return replaced;
};

/**
 * The ARN of a resource by its name, for the types a stack waits long for: a table 13 to 23 s, a bucket 14 to 16 s and a
 * stream 7 s (measured 23 Dec 2026). A name that is not plain text gives no ARN.
 */
const getArnFromName = ({ Type, Properties: properties }: TemplateResource): string | undefined => {
  if (!isRecord(properties)) return undefined;
  const named = (prefix: string, name: unknown) => (typeof name === 'string' ? `${prefix}${name}` : undefined);
  const inRegion = '\${AWS::Region}:\${AWS::AccountId}';
  if (Type === 'AWS::DynamoDB::GlobalTable') {
    return named(`arn:\${AWS::Partition}:dynamodb:${inRegion}:table/`, properties.TableName);
  }
  if (Type === 'AWS::Kinesis::Stream') {
    return named(`arn:\${AWS::Partition}:kinesis:${inRegion}:stream/`, properties.Name);
  }
  if (Type === 'AWS::S3::Bucket') return named('arn:\${AWS::Partition}:s3:::', properties.BucketName);
  return undefined;
};

/**
 * Lets a new role be created at the same time as the tables, buckets and streams its statements allow: it names them by
 * the ARN built from their name instead of `Fn::GetAtt`. A role takes about 19 s, so a function connected to a table
 * waited for the table and then for its role. What uses the role keeps waiting for the resource, through `DependsOn`
 * when it has no reference of its own.
 *
 * A deployed role keeps the form it was deployed with. In an update the order matters: a role that switches from one
 * table to a new one must not lose the old table while the new one is still being created.
 */
export const createNewRolesBesideTheirResources = ({
  template,
  deployedTemplate,
  stacktapeLogicalNames
}: {
  template: CloudFormationTemplate;
  deployedTemplate: CloudFormationTemplate | undefined;
  /** Logical IDs of resources Stacktape synthesizes (not user CloudFormation resources or CDK constructs). */
  stacktapeLogicalNames: Set<string>;
}) => {
  const logicalIds = new Set(Object.keys(template.Resources));
  for (const [roleLogicalName, role] of Object.entries(template.Resources)) {
    if (role.Type !== 'AWS::IAM::Role' || !stacktapeLogicalNames.has(roleLogicalName)) continue;
    const deployedRole = deployedTemplate?.Resources?.[roleLogicalName];
    const deployedText = deployedRole && JSON.stringify(deployedRole);
    const replaced = replaceArnsInPolicyStatements(
      role,
      (logicalName) => {
        const target = template.Resources[logicalName];
        const arn = target && getArnFromName(target);
        // The quotes count: the deployed role may name another resource whose name starts with this one.
        return arn && (!deployedText || deployedText.includes(JSON.stringify(arn))) ? sub(arn) : undefined;
      },
      { insideFunctions: true }
    );
    if (!replaced.size) continue;
    for (const [logicalName, resource] of Object.entries(template.Resources)) {
      if (logicalName === roleLogicalName) continue;
      const dependencies = getTemplateDependencies(resource, logicalIds);
      if (!dependencies.has(roleLogicalName)) continue;
      const missing = [...replaced].filter((target) => target !== logicalName && !dependencies.has(target));
      if (missing.length) {
        resource.DependsOn = [...[resource.DependsOn ?? []].flat(), ...missing] as TemplateResource['DependsOn'];
      }
    }
  }
};
