import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { SSR_ORIGINAL_URI_HEADER } from '@stacktape/packaging/web/constants';
import { isRecord } from '@utils/misc';

const headersInCacheKey = (template: CloudFormationTemplate | undefined) => {
  let value: unknown = template?.Resources?.[cfLogicalNames.cloudfrontDefaultCachePolicy('DefDynamic')];
  for (const key of ['Properties', 'CachePolicyConfig', 'ParametersInCacheKeyAndForwardedToOrigin', 'HeadersConfig']) {
    value = isRecord(value) ? value[key] : undefined;
  }
  return isRecord(value) && Array.isArray(value.Headers) ? { headers: value.Headers as unknown[] } : undefined;
};

/**
 * Keeps the original-path header in the shared default cache policy of a stack that has it there.
 *
 * Up to 4.3.0, an SSR web without a policy of its own added the header to this one. CloudFormation can change the policy
 * while the deployed distribution still uses it. Without the header, `/about` and `/about/` share a cached response, and
 * a redirect from one to the other becomes a loop. The header stays for good: only the CDN of an SSR web sets it, so for
 * other routes it changes nothing.
 */
export const keepOriginalUriInSharedCachePolicy = ({
  template,
  deployedTemplate
}: {
  template: CloudFormationTemplate;
  deployedTemplate: CloudFormationTemplate | undefined;
}) => {
  const kept = headersInCacheKey(template);
  if (!kept || kept.headers.includes(SSR_ORIGINAL_URI_HEADER)) return;
  if (headersInCacheKey(deployedTemplate)?.headers.includes(SSR_ORIGINAL_URI_HEADER)) {
    kept.headers.push(SSR_ORIGINAL_URI_HEADER);
  }
};
