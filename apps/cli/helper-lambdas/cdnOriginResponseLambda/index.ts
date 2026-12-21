import type { StpCdnAttachableResourceType } from '@domain-services/config-manager/resolved-types/resources';
import type { CloudFrontHeaders, CloudFrontResponseHandler } from 'aws-lambda';
import { stacktapeCloudfrontHeaders } from '@helper-lambdas/cloudfront/cloudfront-origin-headers';

const handler: CloudFrontResponseHandler = async (event) => {
  const { request, response } = event.Records[0].cf;
  const { origin } = request;
  if (!origin) {
    throw new Error('The CDN origin response function received a request without an origin.');
  }

  const originType: StpCdnAttachableResourceType = (origin.custom || origin.s3).customHeaders[
    stacktapeCloudfrontHeaders.originType().toLowerCase()
  ][0].value as StpCdnAttachableResourceType;
  // remove x-amz-meta prefix from all x-amz-meta headers taken from buckets
  if (originType === 'bucket') {
    const modifiedHeaders: CloudFrontHeaders = {};
    const searchPrefix = 'x-amz-meta-';
    Object.entries(response.headers).forEach(([headerName, [{ key, value }]]) => {
      if (headerName.startsWith(searchPrefix)) {
        if (key === undefined) {
          throw new Error(`The CDN origin response function received the ${headerName} header without its key.`);
        }
        modifiedHeaders[headerName.slice(searchPrefix.length)] = [{ key: key.slice(searchPrefix.length), value }];
      } else {
        modifiedHeaders[headerName] = [{ key, value }];
      }
    });
    response.headers = modifiedHeaders;
  }

  return response;
};

export default handler;
