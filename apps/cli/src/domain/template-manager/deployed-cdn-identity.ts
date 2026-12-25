import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getStpNameForResource } from '@stacktape/naming/stacktape-resource-names';
import { isRecord } from '@utils/misc';

/** The two names a Next.js web can have for the identity its CDN reads the bucket with: one per value of the option. */
const identitiesOfSite = (siteName: string) =>
  ['serverFunction', 'bucket'].map((nested) =>
    cfLogicalNames.cloudfrontOriginAccessIdentity(
      getStpNameForResource({ nameChain: [siteName, nested], parentResourceType: 'nextjs-web' })
    )
  );

const hasIdentity = (template: CloudFormationTemplate, logicalId: string) =>
  template.Resources[logicalId]?.Type === 'AWS::CloudFront::CloudFrontOriginAccessIdentity';

/** Points `${from}` and `${from.Attribute}` to the new name, unless the `Fn::Sub` has a variable called that. */
const renameInSubstitution = (text: unknown, variables: unknown, from: string, to: string) =>
  typeof text === 'string'
    ? text.replace(/\$\{([^!}.]+)(\.[^}]*)?\}/g, (placeholder: string, name: string, attribute = '') =>
        name !== from || (isRecord(variables) && `${name}${attribute}` in variables)
          ? placeholder
          : `\${${to}${attribute}}`
      )
    : text;

/** Changes `Ref`, `Fn::GetAtt` and `Fn::Sub` inside `value` that refer to `from`. Other text stays as it is. */
const renameReferences = (value: unknown, from: string, to: string) => {
  if (Array.isArray(value)) {
    for (const item of value) renameReferences(item, from, to);
    return;
  }
  if (!isRecord(value)) return;
  const entries = Object.entries(value);
  for (const [key, item] of entries) {
    // CloudFormation functions are objects with one key. In any other object, these keys are ordinary data.
    if (entries.length === 1) {
      if (key === 'Ref' && item === from) value[key] = to;
      if (key === 'Fn::GetAtt' && Array.isArray(item) && item[0] === from) item[0] = to;
      if (key === 'Fn::GetAtt' && typeof item === 'string' && item.startsWith(`${from}.`)) {
        value[key] = `${to}${item.slice(from.length)}`;
      }
      if (key === 'Fn::Sub' && typeof item === 'string') value[key] = renameInSubstitution(item, undefined, from, to);
      if (key === 'Fn::Sub' && Array.isArray(item)) item[0] = renameInSubstitution(item[0], item[1], from, to);
    }
    renameReferences(item, from, to);
  }
};

const renameResource = (template: CloudFormationTemplate, from: string, to: string) => {
  template.Resources = Object.fromEntries(
    Object.entries(template.Resources).map(([logicalId, resource]) => [logicalId === from ? to : logicalId, resource])
  );
  for (const resource of Object.values(template.Resources)) {
    renameReferences(resource, from, to);
    if (resource.DependsOn === from) resource.DependsOn = to;
    if (Array.isArray(resource.DependsOn)) {
      resource.DependsOn = resource.DependsOn.map((logicalId) => (logicalId === from ? to : logicalId));
    }
  }
  renameReferences(template.Outputs, from, to);
};

/**
 * Lets the CDN of a deployed Next.js web keep the identity it reads its bucket with.
 *
 * Stacktape names this identity after the resource the CDN belongs to: the server function, or the bucket with
 * `useEdgeLambda`. Changing the option would replace the identity. Measured on AWS, files that a CloudFront location
 * had not cached then answered 403 for about five minutes: some locations still used the old identity, whose access was
 * gone, and others already used the new one, which does not work everywhere at once. So the identity keeps the name it
 * was created with. Its comment follows the new setting, which CloudFormation changes without replacing it.
 */
export const keepIdentityOfDeployedNextjsWebs = ({
  template,
  deployedTemplate,
  siteNames
}: {
  template: CloudFormationTemplate;
  deployedTemplate: CloudFormationTemplate | undefined;
  /** The `nextjs-web` resources of the stack. */
  siteNames: string[];
}) => {
  if (!deployedTemplate?.Resources) return;
  for (const siteName of siteNames) {
    const [deployed, ...otherDeployed] = identitiesOfSite(siteName).filter((id) => hasIdentity(deployedTemplate, id));
    const [planned, ...otherPlanned] = identitiesOfSite(siteName).filter((id) => template.Resources[id]);
    if (!deployed || !planned || deployed === planned || otherDeployed.length || otherPlanned.length) continue;
    renameResource(template, planned, deployed);
  }
};
