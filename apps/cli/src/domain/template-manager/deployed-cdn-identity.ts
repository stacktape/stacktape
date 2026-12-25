import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';

const resourcesOfType = (template: CloudFormationTemplate, type: string) =>
  Object.entries(template.Resources).filter(([, resource]) => resource.Type === type);

/** A logical ID as a whole word, which finds it in `Ref`, `Fn::GetAtt`, `Fn::Sub`, `DependsOn` and as a key. */
const wholeWord = (logicalId: string) => new RegExp(`\\b${logicalId}\\b`, 'g');

/** The identity that a distribution reads its bucket with. */
const getIdentity = (template: CloudFormationTemplate, distributionId: string) => {
  const distribution = JSON.stringify(template.Resources[distributionId] ?? {});
  return resourcesOfType(template, 'AWS::CloudFront::CloudFrontOriginAccessIdentity').find(([logicalId]) =>
    wholeWord(logicalId).test(distribution)
  )?.[0];
};

/**
 * Returns the template with each deployed CDN still reading its bucket with the identity it has.
 *
 * A Next.js web names this identity after the resource its CDN belongs to: the server function, or the bucket with
 * `useEdgeLambda`. Changing the option would replace the identity. Measured on AWS, files that a CloudFront location
 * had not cached then answered 403 for about five minutes: some locations still used the old identity, whose access was
 * gone, and others already used the new one, which does not work everywhere at once. So the site keeps the identity it
 * was created with.
 */
export const keepIdentityOfDeployedCdns = ({
  template,
  deployedTemplate
}: {
  template: CloudFormationTemplate;
  deployedTemplate: CloudFormationTemplate | undefined;
}): CloudFormationTemplate => {
  if (!deployedTemplate?.Resources) return template;
  let result = template;
  for (const [distributionId] of resourcesOfType(deployedTemplate, 'AWS::CloudFront::Distribution')) {
    const deployed = getIdentity(deployedTemplate, distributionId);
    const planned = getIdentity(result, distributionId);
    if (!deployed || !planned || result.Resources[deployed] || deployedTemplate.Resources[planned]) continue;
    const renamed: CloudFormationTemplate = JSON.parse(JSON.stringify(result).replace(wholeWord(planned), deployed));
    result = renamed;
    result.Resources[deployed] = deployedTemplate.Resources[deployed];
  }
  return result;
};
