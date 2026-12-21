import type { StpCdnOriginTargetableByRouteRewrite } from '@domain-services/config-manager/resolved-types/resources';
import type { CloudFrontRequestHandler } from 'aws-lambda';
import { S3 } from '@aws-sdk/client-s3';
import { stacktapeCloudfrontHeaders } from '@helper-lambdas/cloudfront/cloudfront-origin-headers';

const hasExtensionRegex = /(.+)\.[a-z0-9]+$/i;

let s3Client: S3;

const handler: CloudFrontRequestHandler = async (event) => {
  const request = event.Records[0].cf.request;
  const url: string = removeTrailingSlash(request.uri);
  const { origin } = request;
  if (!origin) {
    throw new Error('The CDN origin request function received a request without an origin.');
  }

  // based on customHeaders determine what modifications should be made to request
  const originType: StpCdnOriginTargetableByRouteRewrite = (origin.custom || origin.s3).customHeaders[
    stacktapeCloudfrontHeaders.originType().toLowerCase()
  ][0].value as StpCdnOriginTargetableByRouteRewrite;

  // the uri manipulation operations are only applicable for bucket origins
  // we only transform/modify paths which do NOT have extensions (i.e paths ending with ".json", ".jpg" are never transformed)
  if (originType === 'bucket' && !url.match(hasExtensionRegex)) {
    const s3Origin = origin.s3;
    if (!s3Origin) {
      throw new Error('The CDN origin request function expected an S3 origin for a bucket.');
    }
    const isSpa = s3Origin.customHeaders[stacktapeCloudfrontHeaders.spaHeader().toLowerCase()][0].value === 'true';
    if (isSpa) {
      request.uri = '/index.html';
      // once we know it is SPA, there should be no more operations, therefore we can return(forward) request
      return request;
    }
    const optimizeUrl =
      request.method === 'GET' &&
      s3Origin.customHeaders[stacktapeCloudfrontHeaders.urlOptimization().toLowerCase()][0].value === 'true';
    if (optimizeUrl) {
      if (!s3Client) {
        s3Client = new S3({ region: s3Origin.region });
      }
      const bucketName: string = s3Origin.domainName.split('.')[0];
      if (await objectExistsInBucket(`${url}/index.html`, bucketName)) {
        request.uri = `${url}/index.html`;
      } else {
        request.uri = `${url}.html`;
      }
    }
    return request;
  }

  const rewriteHostHeaderExists = (origin.custom || origin.s3).customHeaders?.[
    stacktapeCloudfrontHeaders.rewriteHostHeader().toLowerCase()
  ]?.length;
  if (rewriteHostHeaderExists) {
    const customOrigin = origin.custom;
    if (!customOrigin) {
      throw new Error('The CDN origin request function can rewrite the host header only for a custom origin.');
    }
    request.headers.host = [
      {
        value: customOrigin.customHeaders[stacktapeCloudfrontHeaders.rewriteHostHeader().toLowerCase()][0].value
      }
    ];
  }
  return request;
};

const removeTrailingSlash = (url: string) => {
  return url.endsWith('/') ? url.slice(0, -1) : url;
};

const objectExistsInBucket = async (objectKey: string, bucketName: string) => {
  try {
    await s3Client.headObject({ Bucket: bucketName, Key: objectKey.slice(1) });
  } catch {
    return false;
  }
  return true;
};

export default handler;
