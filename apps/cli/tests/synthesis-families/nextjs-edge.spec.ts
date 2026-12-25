/**
 * A Next.js web with `useEdgeLambda: true` puts its CDN in front of its bucket. Up to 4.3.0, CloudFormation refused to
 * create such a site: its image function got the address of that CDN from `connectTo`, and the CDN needs the URL of the
 * image function.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { isRecord } from '@utils/misc';
import { tuiManager } from '@application-services/tui-manager';
import { describe, expect, spyOn, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { recordAt } from '../../scripts/support/json-path';
import { synthesizeFixture } from '../characterization/synthesis-fixture';

const templateOutputDirectory = process.env.STACKTAPE_SYNTHESIS_FAMILY_TEMPLATE_OUTPUT_DIR;

type SynthesisOptions = Partial<Parameters<typeof synthesizeFixture>[0]>;

const site = (properties: Record<string, unknown> = {}) => ({
  type: 'nextjs-web',
  properties: { appDirectory: './web', ...properties }
});

const synthesizeConfig = async (
  name: string,
  config: Record<string, unknown>,
  options: SynthesisOptions = {}
): Promise<CloudFormationTemplate> => {
  const template = await synthesizeFixture({
    compiledConfig: { config, transforms: {} } as never,
    workingDir: join(import.meta.dir, 'fixtures'),
    ...options
  });
  if (templateOutputDirectory) {
    await mkdir(templateOutputDirectory, { recursive: true });
    await writeFile(join(templateOutputDirectory, `nextjs-${name}.json`), JSON.stringify(template, null, 2));
  }
  return template;
};

const synthesize = (name: string, properties: Record<string, unknown>, options?: SynthesisOptions) =>
  synthesizeConfig(name, { resources: { web: site(properties) } }, options);

/** The resources a value refers to, which CloudFormation creates before the resource that has it. */
const referencesIn = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(referencesIn);
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, item]) => {
    if (key === 'Ref') return [String(item)];
    if (key === 'Fn::GetAtt') return [Array.isArray(item) ? String(item[0]) : String(item).split('.')[0]];
    if (key !== 'Fn::Sub') return referencesIn(item);
    const [text, variables] = Array.isArray(item) ? item : [item];
    return [...[...String(text).matchAll(/\$\{(\w+)/g)].map(([, name]) => name), ...referencesIn(variables)];
  });
};

const resourcesInCircles = ({ Resources }: CloudFormationTemplate) => {
  const neededBy = (name: string) =>
    [...referencesIn(Resources[name].Properties), ...[Resources[name].DependsOn ?? []].flat()].filter(
      (needed) => Resources[needed]
    );
  return Object.keys(Resources).filter((start) => {
    const seen = new Set<string>();
    const queue = neededBy(start);
    for (const name of queue) {
      if (seen.has(name)) continue;
      seen.add(name);
      queue.push(...neededBy(name));
    }
    return seen.has(start);
  });
};

const customDomains = [
  {
    domainName: 'www.example.com',
    customCertificateArn: 'arn:aws:acm:us-east-1:123456789999:certificate/00000000-0000-0000-0000-000000000000',
    disableDnsRecordCreation: true
  }
];

describe('a Next.js web at the edge', () => {
  test.each([
    ['without a domain', { consoleConnected: false }, {}],
    ['with a default domain', { identity: { projectName: 'edge' } }, {}],
    ['with a custom domain', {}, { customDomains }]
  ] as const)('%s, refers to no resource that needs it', async (name, options, properties) => {
    const template = await synthesize(
      `edge-${name.replaceAll(' ', '-')}`,
      { useEdgeLambda: true, ...properties },
      options
    );
    expect(resourcesInCircles(template)).toEqual([]);
  });

  test('has an image function that can read the images of the site', async () => {
    const template = await synthesize('edge-images', { useEdgeLambda: true });
    const { Environment } = recordAt(template.Resources.WebImageFunctionFunction, 'Properties');
    expect(recordAt(Environment, 'Variables')).toMatchObject({
      BUCKET_NAME: { Ref: 'WebBucketBucket' },
      BUCKET_KEY_PREFIX: '_assets'
    });
    const bucketArn = { 'Fn::GetAtt': ['WebBucketBucket', 'Arn'] };
    const policies = JSON.parse(
      JSON.stringify(recordAt(template.Resources.WebImageFunctionRole, 'Properties').Policies)
    ) as { PolicyDocument: { Statement: unknown[] } }[];
    expect(policies.flatMap(({ PolicyDocument }) => PolicyDocument.Statement)).toEqual(
      expect.arrayContaining([
        { Effect: 'Allow', Action: ['s3:ListBucket'], Resource: [bucketArn] },
        { Effect: 'Allow', Action: ['s3:GetObject'], Resource: [{ 'Fn::Join': ['', [bucketArn, '/_assets/*']] }] }
      ])
    );
  });

  test('warns that the option is deprecated, and a regional site does not', async () => {
    const warn = spyOn(tuiManager, 'warn').mockImplementation(() => {});
    try {
      const deprecations = () =>
        warn.mock.calls.filter(([message]) => message.includes('`useEdgeLambda` is deprecated'));
      await synthesize('regional', {});
      expect(deprecations()).toEqual([]);
      await synthesize('edge-deprecated', { useEdgeLambda: true });
      expect(deprecations()).toEqual([[expect.stringContaining('nextjs-web "web"')]]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('changing where the server of a Next.js web runs', () => {
  const REGIONAL = 'WebServerFunctionCdnCloudFrontOriginAccessIdentity';
  const EDGE = 'WebBucketCdnCloudFrontOriginAccessIdentity';

  /** Everything that decides whether CloudFront may read the site's files. */
  const bucketAccess = ({ Resources }: CloudFormationTemplate) => ({
    identities: Object.keys(Resources).filter(
      (name) => Resources[name].Type === 'AWS::CloudFront::CloudFrontOriginAccessIdentity'
    ),
    readsWith: [...new Set(referencesIn(Resources.WebCdnDistribution0))].filter((name) =>
      name.endsWith('OriginAccessIdentity')
    ),
    readers: referencesIn(recordAt(recordAt(Resources.WebBucketBucketPolicy, 'Properties').PolicyDocument).Statement)
  });

  // A new identity works only after some minutes in all CloudFront locations, and removing the old one breaks those
  // that still use it: files they have not cached answer 403.
  test.each([
    ['to the edge', false, REGIONAL],
    ['to the region', true, EDGE]
  ] as const)('%s, keeps the identity its CDN reads the bucket with', async (_, fromEdge, identity) => {
    const deployed = await synthesize('switch-from', { useEdgeLambda: fromEdge });
    const access = bucketAccess(deployed);
    expect(access.readsWith).toEqual([identity]);
    expect(access.identities).toEqual([identity]);

    const name = `switch-to-${fromEdge ? 'regional' : 'edge'}`;
    const switched = await synthesize(name, { useEdgeLambda: !fromEdge }, { deployedTemplate: deployed });
    expect(bucketAccess(switched)).toEqual(access);
    expect(Boolean(switched.Resources.WebServerFunctionFunction)).toBe(fromEdge);
    expect(resourcesInCircles(switched)).toEqual([]);

    const later = await synthesize(`${name}-later`, { useEdgeLambda: !fromEdge }, { deployedTemplate: switched });
    expect(bucketAccess(later)).toEqual(access);
    const back = await synthesize(`${name}-back`, { useEdgeLambda: fromEdge }, { deployedTemplate: later });
    expect(bucketAccess(back)).toEqual(access);
  });

  test.each([false, true])('does not touch a site that keeps its setting (edge: %p)', async (useEdgeLambda) => {
    const deployed = await synthesize('unchanged', { useEdgeLambda });
    const updated = await synthesize('unchanged-again', { useEdgeLambda }, { deployedTemplate: deployed });
    expect(bucketAccess(updated)).toEqual(bucketAccess(deployed));
    expect(Object.keys(updated.Resources)).toEqual(Object.keys(deployed.Resources));
  });

  /** Every value of the template with its place, without those that differ between two runs. */
  const values = (value: unknown, path = ''): string[] =>
    isRecord(value) || Array.isArray(value)
      ? Object.entries(value).flatMap(([key, item]) => values(item, `${path}/${key}`))
      : [`${path} = ${JSON.stringify(value)}`];
  const changesBetween = (one: CloudFormationTemplate, other: CloudFormationTemplate) => {
    const [before, after] = [one, other].map(({ Resources, Outputs }) =>
      values({ Resources, Outputs }).filter((line) => !/InsertCustomResource\/Properties\/version = "\d+"$/.test(line))
    );
    const newLines = (lines: string[], old: string[]) => lines.filter((line) => !old.includes(line)).toSorted();
    return { removed: newLines(before, after), added: newLines(after, before) };
  };

  // Resources a customer adds: a CDN of their own, and texts that contain the names of identities.
  const customerResources = (bucket: string, identity: string) => ({
    [bucket]: { Type: 'AWS::S3::Bucket' },
    [identity]: {
      Type: 'AWS::CloudFront::CloudFrontOriginAccessIdentity',
      Properties: { CloudFrontOriginAccessIdentityConfig: { Comment: { Ref: bucket } } }
    },
    AssetsCdn: {
      Type: 'AWS::CloudFront::Distribution',
      Properties: {
        DistributionConfig: {
          Enabled: true,
          DefaultCacheBehavior: {
            TargetOriginId: 'files',
            ViewerProtocolPolicy: 'https-only',
            CachePolicyId: '658327ea-f89d-4fab-a63d-7e88639e58f6'
          },
          Origins: [
            {
              Id: 'files',
              DomainName: { 'Fn::GetAtt': [bucket, 'RegionalDomainName'] },
              S3OriginConfig: {
                OriginAccessIdentity: { 'Fn::Sub': `origin-access-identity/cloudfront/\${${identity}}` }
              }
            }
          ]
        }
      }
    },
    Folder: { Type: 'AWS::SSM::Parameter', Properties: { Type: 'String', Value: '/assets/images' } },
    Note: { Type: 'AWS::SSM::Parameter', Properties: { Type: 'String', Value: `${REGIONAL} ${EDGE}` } }
  });

  test.each([
    ['the bucket and the identity', 'LegacyBucket'],
    ['only the identity', 'StaticBucket']
  ])("does not touch a customer's own CDN that changes %s", async (_, legacyBucket) => {
    const config = { resources: {}, cloudformationResources: customerResources('StaticBucket', 'assets') };
    const deployed = await synthesizeConfig('customer-cdn-before', {
      resources: {},
      cloudformationResources: customerResources(legacyBucket, 'LegacyIdentity')
    });
    const updated = await synthesizeConfig('customer-cdn-after', config, { deployedTemplate: deployed });
    expect(changesBetween(await synthesizeConfig('customer-cdn-new', config), updated)).toEqual({
      removed: [],
      added: []
    });
    expect(updated.Resources).toMatchObject(config.cloudformationResources);
  });

  test('changes only the name of the identity, also with two sites that switch in opposite directions', async () => {
    const config = (webAtEdge: boolean, bucket: string, identity: string) => ({
      resources: { web: site({ useEdgeLambda: webAtEdge }), shop: site({ useEdgeLambda: !webAtEdge }) },
      cloudformationResources: customerResources(bucket, identity)
    });
    const deployed = await synthesizeConfig('two-sites-before', config(false, 'LegacyBucket', 'LegacyIdentity'));
    const after = config(true, 'StaticBucket', 'assets');
    const planned = await synthesizeConfig('two-sites-new', after);
    const switched = await synthesizeConfig('two-sites-after', after, { deployedTemplate: deployed });

    const SHOP_REGIONAL = 'ShopServerFunctionCdnCloudFrontOriginAccessIdentity';
    const SHOP_EDGE = 'ShopBucketCdnCloudFrontOriginAccessIdentity';
    const valuesWithIdentity = (siteName: string, identity: string, comment: string, origins: number[]) => [
      `/Resources/${identity}/Type = "AWS::CloudFront::CloudFrontOriginAccessIdentity"`,
      `/Resources/${identity}/Properties/CloudFrontOriginAccessIdentityConfig/Comment = "${comment}"`,
      ...origins.map(
        (index) =>
          `/Resources/${siteName}CdnDistribution0/Properties/DistributionConfig/Origins/${index}/S3OriginConfig/OriginAccessIdentity/Fn::Join/1/1/Ref = "${identity}"`
      ),
      ...[0, 1].map(
        (index) =>
          `/Resources/${siteName}BucketBucketPolicy/Properties/PolicyDocument/Statement/${index}/Principal/CanonicalUser/Fn::GetAtt/0 = "${identity}"`
      )
    ];
    const webComment = 'webBucket attached distros - Access Identity';
    const shopComment = 'shopServerFunction attached distros - Access Identity';
    expect(changesBetween(planned, switched)).toEqual({
      removed: [
        ...valuesWithIdentity('Web', EDGE, webComment, [0, 1, 2, 4]),
        ...valuesWithIdentity('Shop', SHOP_REGIONAL, shopComment, [4])
      ].toSorted(),
      added: [
        ...valuesWithIdentity('Web', REGIONAL, webComment, [0, 1, 2, 4]),
        ...valuesWithIdentity('Shop', SHOP_EDGE, shopComment, [4])
      ].toSorted()
    });
    expect(resourcesInCircles(switched)).toEqual([]);
  });
});
