import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { tuiManager } from '@application-services/tui-manager';
import { configManager } from '@domain-services/config-manager';
import { templateManager } from '@domain-services/template-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { deploymentArtifactManager as manager } from './index';
import { CLOUD_MAP_DRAIN_IMAGES, cloudMapDrainImageTag } from './cloud-map-drain-image';
import { getCfTemplateS3Key, getStpTemplateS3Key, PRICE_BASELINE_UNKNOWN_METADATA_KEY } from './artifact-names';
import { loadPriceSnapshot } from '../price-estimate/snapshot';
import { startStackPriceEstimate } from '../price-estimate/stack-price';

/** The bundled prices only: a unit test never downloads. */
const bundledPrices = () => loadPriceSnapshot();

let template: CloudFormationTemplate;
const repository = '123456789012.dkr.ecr.eu-west-1.amazonaws.com/deployment';
let restore: ReturnType<typeof spyOn<typeof awsSdkManager.ecr, 'copyPublicImage'>>;
let warning: ReturnType<typeof spyOn<typeof tuiManager, 'warn'>>;
let readTemplate: ReturnType<typeof spyOn<typeof manager, 'getTemplate'>>;

beforeEach(() => {
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  manager.repositoryName = 'deployment';
  manager.repositoryUrl = repository;
  manager.deploymentBucketName = 'deployment-bucket';
  manager.previousImages = [];
  manager.previousObjects = [
    { name: 'cf-template', version: 'v000001', digest: '', type: 'cf-template', s3Key: getCfTemplateS3Key('v000001') }
  ];
  template = { Resources: {} } as CloudFormationTemplate;
  readTemplate = spyOn(manager, 'getTemplate').mockImplementation(async () => template);
  restore = spyOn(awsSdkManager.ecr, 'copyPublicImage').mockResolvedValue(undefined);
  warning = spyOn(tuiManager, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  readTemplate.mockRestore();
  restore.mockRestore();
  warning.mockRestore();
});

const task = (image: string) => {
  template.Resources.ApiTask = {
    Type: 'AWS::ECS::TaskDefinition',
    Properties: { ContainerDefinitions: [{ Name: 'app', Image: image }] }
  };
};

test.each(Object.values(CLOUD_MAP_DRAIN_IMAGES))(
  'restores missing pinned drain image %s before allowing rollback',
  async (digest) => {
    task(`${repository}@${digest}`);
    await manager.verifyArtifactsForVersion('v000001');
    expect(restore).toHaveBeenCalledWith({
      repositoryName: 'deployment',
      sourceRepository: 'docker/library/busybox',
      digest,
      tag: cloudMapDrainImageTag(digest)
    });
    expect(warning).not.toHaveBeenCalled();
  }
);

test('does not copy a drain image already present by digest', async () => {
  const digest = CLOUD_MAP_DRAIN_IMAGES.amd64;
  task(`${repository}@${digest}`);
  manager.previousImages = [
    { name: '', version: '', digest: '', tag: cloudMapDrainImageTag(digest), dockerDigest: digest }
  ];
  await manager.verifyArtifactsForVersion('v000001');
  expect(restore).not.toHaveBeenCalled();
  expect(warning).not.toHaveBeenCalled();
});

test.each([':app--hash--v000001', '@sha256:' + 'a'.repeat(64)])(
  'warns and permits missing ECS image %s',
  async (suffix) => {
    const image = `${repository}${suffix}`;
    task(image);
    await manager.verifyArtifactsForVersion('v000001');
    expect(restore).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining(`Rollback service ApiTask, container app: image ${image}`)
    );
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('will fail to start'));
  }
);

test('failed drain recovery warns and leaves the emergency rollback available', async () => {
  task(`${repository}@${CLOUD_MAP_DRAIN_IMAGES.arm64}`);
  restore.mockRejectedValue(new Error('registry unavailable'));
  await manager.verifyArtifactsForVersion('v000001');
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('registry unavailable'));
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('will fail to start'));
});

test('missing Lambda images still refuse rollback, even for a known drain digest', async () => {
  const image = `${repository}@${CLOUD_MAP_DRAIN_IMAGES.amd64}`;
  template.Resources.ApiFunction = { Type: 'AWS::Lambda::Function', Properties: { Code: { ImageUri: image } } };
  await expect(manager.verifyArtifactsForVersion('v000001')).rejects.toThrow('cannot be restored');
  expect(restore).not.toHaveBeenCalled();
});

describe('cleanup keeps the artifacts in use', () => {
  const versions = Array.from({ length: 30 }, (_, index) => `v${String(index + 1).padStart(6, '0')}`);
  const objectKey = (version: string) => `api/${version}-digest-${version}.zip`;
  const imageTag = (version: string) => `web--digest-${version}--${version}`;
  const templateNaming = ({ object, image }: { object?: string; image?: string }) =>
    ({
      Resources: {
        ...(object && {
          Api: { Type: 'AWS::Lambda::Function', Properties: { Code: { S3Bucket: 'deployment-bucket', S3Key: object } } }
        }),
        ...(image && {
          Task: {
            Type: 'AWS::ECS::TaskDefinition',
            Properties: { ContainerDefinitions: [{ Name: 'web', Image: image }] }
          }
        })
      }
    }) satisfies CloudFormationTemplate;
  const config = {
    deploymentConfig: { previousVersionsToKeep: 25 },
    allContainersRequiringPackaging: [],
    agentCoreRuntimesRequiringPackaging: []
  };
  let deployedTemplate: CloudFormationTemplate;
  let deletedImages: string[];
  let deletedDigests: string[];
  let deletedObjects: string[];
  /** What ECR lists when cleanup reads the repository again; by default the inventory loaded before uploads. */
  let currentImages: { imageTag?: string; imageDigest: string }[] | undefined;
  const spies: { mockRestore: () => void }[] = [];

  beforeEach(() => {
    manager.previousObjects = versions.map((version) => ({
      name: 'api',
      version,
      digest: `digest-${version}`,
      type: 'user-lambda',
      s3Key: objectKey(version)
    }));
    manager.previousImages = versions.map((version) => ({
      name: 'web',
      version,
      digest: `digest-${version}`,
      tag: imageTag(version),
      dockerDigest: `sha256:${version}`
    }));
    manager.successfullyCreatedObjects = [];
    manager.successfullyUploadedImages = [];
    manager.previouslyUploadedS3KeysUsedInDeployment = [];
    manager.previouslyUploadedImageTagsUsedInDeployment = [];
    deployedTemplate = templateManager.oldTemplate;
    deletedImages = [];
    deletedDigests = [];
    deletedObjects = [];
    currentImages = undefined;
    for (const [key, value] of Object.entries(config))
      Object.defineProperty(configManager, key, { configurable: true, value });
    spies.push(
      spyOn(manager, 'deleteImagesFromEcrRepo').mockImplementation(async (tags, digests) => {
        deletedImages.push(...tags);
        deletedDigests.push(...digests);
      }),
      spyOn(awsSdkManager.ecr, 'listImages').mockImplementation(
        async () =>
          currentImages ??
          manager.previousImages.map(({ tag, dockerDigest }) => ({
            imageTag: tag || undefined,
            imageDigest: dockerDigest
          }))
      ),
      spyOn(manager, 'deleteObjectsFromDeploymentBucket').mockImplementation(async (keys) => {
        deletedObjects.push(...keys);
      })
    );
    Object.defineProperty(stackManager, 'nextVersion', { configurable: true, value: 'v000030' });
  });
  afterEach(() => {
    spies.splice(0).forEach((spy) => spy.mockRestore());
    // The own properties shadowed the class getters; removing them restores those.
    for (const key of Object.keys(config)) delete (configManager as unknown as Record<string, unknown>)[key];
    delete (stackManager as unknown as Record<string, unknown>).nextVersion;
    templateManager.oldTemplate = deployedTemplate;
  });

  // After fast deployments, CloudFormation still runs the template of the last full deployment. A later update that
  // fails rolls the function code back to the artifacts that template names.
  test('after a fast deployment, keeps what the template CloudFormation runs names', async () => {
    templateManager.oldTemplate = templateNaming({
      object: objectKey('v000001'),
      image: `${repository}:${imageTag('v000001')}`
    });
    await manager.deleteAllObsoleteArtifacts();
    // 1 + 25 versions stay; of the four older ones, the template still names v000001.
    expect(deletedObjects).toEqual(['v000002', 'v000003', 'v000004'].map(objectKey));
    expect(deletedImages).toEqual(['v000002', 'v000003', 'v000004'].map(imageTag));
  });

  // A full deployment can switch a service to an older retained tag, for example with `prebuilt-image`.
  test('after a full deployment, keeps what the template just deployed names', async () => {
    templateManager.oldTemplate = templateNaming({ image: `${repository}:${imageTag('v000030')}` });
    await manager.deleteAllObsoleteArtifacts({
      deployedTemplate: templateNaming({ image: `${repository}:${imageTag('v000002')}` })
    });
    expect(deletedImages).toEqual(['v000001', 'v000003', 'v000004'].map(imageTag));
  });

  // ECR deletes a manifest together with its last tag, so a task pinned by digest could no longer start.
  test('keeps every tag of an image the deployed template pins by digest', async () => {
    manager.previousImages.push(
      { name: undefined, version: undefined, digest: undefined, tag: 'stable', dockerDigest: 'sha256:v000001' },
      { name: undefined, version: undefined, digest: undefined, tag: '', dockerDigest: 'sha256:prebuilt' }
    );
    await manager.deleteAllObsoleteArtifacts({
      deployedTemplate: templateNaming({ image: `${repository}@sha256:v000001` })
    });
    expect(deletedImages).toEqual(['v000002', 'v000003', 'v000004'].map(imageTag));
    expect(deletedDigests).toEqual(['sha256:prebuilt']);
  });

  // A failed deployment left manifest D untagged; the retry pushed the same manifest under the tag it deploys. The
  // inventory loaded before uploads still lists D as untagged, and deleting D by digest would delete the new tag too.
  test.each(['deleteAllObsoleteArtifacts', 'deleteArtifactsFixedDeploy'] as const)(
    '%s keeps an untagged manifest that this deployment tagged',
    async (cleanup) => {
      const retriedTag = 'web--retried--v000030';
      manager.previousImages.push(
        { name: undefined, version: undefined, digest: undefined, tag: '', dockerDigest: 'sha256:retried' },
        { name: undefined, version: undefined, digest: undefined, tag: '', dockerDigest: 'sha256:orphan' }
      );
      manager.successfullyUploadedImages = [{ tag: retriedTag, name: 'web' }];
      currentImages = [
        ...manager.previousImages.map(({ tag, dockerDigest }) => ({
          imageTag: tag || undefined,
          imageDigest: dockerDigest
        })),
        { imageTag: retriedTag, imageDigest: 'sha256:retried' }
      ];
      await manager[cleanup]({ deployedTemplate: templateNaming({ image: `${repository}:${retriedTag}` }) });
      expect(deletedDigests).toEqual(['sha256:orphan']);
    }
  );

  // A cache tag has no version, so cleanup would delete it whenever it was there before the deployment started.
  test('keeps the build cache of images that may use one, deployment after deployment', async () => {
    const jsBundle = (jobName: string, customDockerBuildCommands?: string[]) => ({
      jobName,
      packaging: { type: 'js-bundle', properties: { entryfilePath: 'index.ts', customDockerBuildCommands } }
    });
    const jobs = [
      { jobName: 'dockerfile', packaging: { type: 'dockerfile', properties: { buildContextPath: '.' } } },
      jsBundle('commands', ['apk add curl']),
      jsBundle('no-commands', []),
      jsBundle('plain')
    ];
    const agent = jsBundle('agent', ['apk add curl']);
    const configure = (containers: unknown[], runtimes: unknown[]) => {
      for (const [key, value] of Object.entries({
        allContainersRequiringPackaging: containers,
        agentCoreRuntimesRequiringPackaging: runtimes
      }))
        Object.defineProperty(configManager, key, { configurable: true, value });
    };
    /** Every build replaces its cache tag, also the ones that 4.3.0 wrote for each image. */
    const caches = ['dockerfile-cache', 'commands-cache', 'agent-cache'];
    let stored = [...caches, 'no-commands-cache', 'plain-cache'];
    const deploy = async (builtCaches: string[]) => {
      manager.previousImages = stored.map((tag) => ({
        name: undefined,
        version: undefined,
        digest: undefined,
        tag,
        dockerDigest: `sha256:${tag}`
      }));
      deletedImages = [];
      await manager.deleteAllObsoleteArtifacts();
      stored = [...new Set([...stored, ...builtCaches])].filter((tag) => !deletedImages.includes(tag));
      return stored;
    };
    configure(jobs, [agent]);
    for (let deployment = 1; deployment <= 4; deployment++) {
      expect(await deploy(caches), `deployment ${deployment}`).toEqual(caches);
    }
    // The cache goes with its job.
    configure(jobs.slice(0, 1), []);
    expect(await deploy([])).toEqual(['dockerfile-cache']);
  });

  // Retrying a failed deployment with `--no-cache` uploads unchanged artifacts again under the same key and tag.
  test('after fixing a failed deployment, keeps what this deployment uploaded again', async () => {
    manager.previousObjects.push({
      name: 'api',
      version: 'v000030',
      digest: 'abandoned',
      type: 'user-lambda',
      s3Key: 'api/v000030-abandoned.zip'
    });
    manager.previousImages.push({
      name: 'web',
      version: 'v000030',
      digest: 'abandoned',
      tag: 'web--abandoned--v000030',
      dockerDigest: 'sha256:abandoned'
    });
    manager.successfullyCreatedObjects = [{ s3Key: objectKey('v000030'), name: 'api' }];
    manager.successfullyUploadedImages = [{ tag: imageTag('v000030'), name: 'web' }];
    await manager.deleteArtifactsFixedDeploy({
      deployedTemplate: templateNaming({ object: objectKey('v000030'), image: `${repository}:${imageTag('v000030')}` })
    });
    expect(deletedObjects).toEqual(['api/v000030-abandoned.zip']);
    expect(deletedImages).toEqual(['web--abandoned--v000030']);
  });
});

/**
 * The configuration a rollback stores for the next price comparison is optional: no failure or slowness of it may stop
 * the rollback, and the new release never keeps a configuration another attempt left behind (review P0-2).
 */
describe('the configuration a rollback stores for the next price comparison', () => {
  const sourceKey = getStpTemplateS3Key('v000001');
  const targetKey = getStpTemplateS3Key('v000004');
  let copy: ReturnType<typeof spyOn<typeof awsSdkManager.s3, 'copyObject'>>;
  let remove: ReturnType<typeof spyOn<typeof awsSdkManager.s3, 'deleteObject'>>;
  let put: ReturnType<typeof spyOn<typeof awsSdkManager.s3, 'putObject'>>;

  beforeEach(() => {
    manager.previousObjects.push({
      name: 'stp-template',
      version: 'v000001',
      digest: '',
      type: 'stp-template',
      s3Key: sourceKey
    } as never);
    copy = spyOn(awsSdkManager.s3, 'copyObject').mockResolvedValue({} as never);
    remove = spyOn(awsSdkManager.s3, 'deleteObject').mockResolvedValue({} as never);
    put = spyOn(awsSdkManager.s3, 'putObject').mockResolvedValue({} as never);
  });
  afterEach(() => {
    copy.mockRestore();
    remove.mockRestore();
    put.mockRestore();
  });

  test('copies the restored release’s configuration to the new release', async () => {
    expect(await manager.recordRestoredConfig({ sourceVersion: 'v000001', newVersion: 'v000004' })).toEqual({
      copied: true,
      trusted: true
    });
    expect(copy).toHaveBeenCalledWith(expect.objectContaining({ sourceKey, targetKey }));
    expect(remove).not.toHaveBeenCalled();
  });

  test('without a stored configuration, deletes what an earlier failed attempt left under the new release', async () => {
    manager.previousObjects = manager.previousObjects.filter(({ s3Key }) => s3Key !== sourceKey);
    expect(await manager.recordRestoredConfig({ sourceVersion: 'v000001', newVersion: 'v000004' })).toEqual({
      copied: false,
      trusted: true
    });
    expect(copy).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ bucketName: 'deployment-bucket', s3Key: targetKey }));
  });

  test('a copy the role may not make, or a source removed since the listing, does not stop the rollback', async () => {
    for (const error of ['AccessDenied', 'NoSuchKey']) {
      copy.mockRejectedValueOnce(Object.assign(new Error(error), { name: error }));
      remove.mockRejectedValueOnce(new Error('AccessDenied'));
      expect(await manager.recordRestoredConfig({ sourceVersion: 'v000001', newVersion: 'v000004' })).toEqual({
        copied: false,
        trusted: false
      });
    }
    copy.mockRejectedValueOnce(new Error('AccessDenied'));
    const prepared = await manager.prepareRollbackTemplate('v000001', 'v000004');
    expect(prepared.templateUrl).toContain(getCfTemplateS3Key('v000004'));
    expect(put).toHaveBeenCalledTimes(1);
  });

  test('rolls back to a release whose function has its tags under a condition', async () => {
    const Tags = { 'Fn::If': ['IsProduction', [{ Key: 'team', Value: 'payments' }], { Ref: 'AWS::NoValue' }] };
    template.Resources.ApiFunction = {
      Type: 'AWS::Lambda::Function',
      Properties: { Code: { ZipFile: 'exports.handler = () => {}' }, Tags }
    } as never;
    const prepared = await manager.prepareRollbackTemplate('v000001', 'v000004');
    expect(prepared.template.Resources.ApiFunction!.Properties).toMatchObject({ Tags });
  });

  test('when neither the copy nor the cleanup works, the release is marked and the next deploy does not compare (re-check P0-2)', async () => {
    // The reviewer's case: the copy and the removal of a failed attempt's leftover are both denied.
    copy.mockRejectedValueOnce(new Error('AccessDenied'));
    remove.mockRejectedValueOnce(new Error('AccessDenied'));
    const { template: rolledBack } = await manager.prepareRollbackTemplate('v000001', 'v000004');
    expect(rolledBack.Metadata).toEqual({ [PRICE_BASELINE_UNKNOWN_METADATA_KEY]: 'v000004' });
    expect(String(put.mock.calls.at(-1)?.[0].body)).toContain(`${PRICE_BASELINE_UNKNOWN_METADATA_KEY}: v000004`);

    const reads: string[] = [];
    const nextDeploy = await startStackPriceEstimate({
      config: { resources: {} } as never,
      region: 'eu-west-1',
      bucketName: 'deployment-bucket',
      deployedVersion: 'v000004',
      deployedTemplate: rolledBack,
      loadPrices: bundledPrices,
      readDeployedConfig: async ({ version }) => {
        reads.push(version);
        return 'resources: {}';
      }
    }).result();
    expect(reads).toEqual([]);
    expect(nextDeploy.estimate).toBeDefined();
    expect(nextDeploy.noComparisonReason).toBe(
      'The rollback that created v000004 could not store its configuration, so the deployed configuration is not known.'
    );

    // A later release (here a fast deploy that stored its own configuration) is compared again.
    const later = await startStackPriceEstimate({
      config: { resources: {} } as never,
      region: 'eu-west-1',
      bucketName: 'deployment-bucket',
      deployedVersion: 'v000005',
      deployedTemplate: rolledBack,
      loadPrices: bundledPrices,
      readDeployedConfig: async () => 'resources: {}'
    }).result();
    expect(later.comparison?.deployedVersion).toBe('v000005');

    // A rollback that could store or clean up leaves no mark, also when its source template had one.
    template.Metadata = { [PRICE_BASELINE_UNKNOWN_METADATA_KEY]: 'v000001' };
    const { template: clean } = await manager.prepareRollbackTemplate('v000001', 'v000006');
    expect(clean.Metadata).toBeUndefined();
  });

  test('a copy that hangs is abandoned within its time limit', async () => {
    let aborted = false;
    copy.mockImplementation(
      ({ abortSignal }) =>
        new Promise((_, reject) =>
          abortSignal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          })
        )
    );
    const started = performance.now();
    expect(
      await manager.recordRestoredConfig({ sourceVersion: 'v000001', newVersion: 'v000004', timeoutMs: 100 })
    ).toEqual({ copied: false, trusted: true });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(aborted).toBe(true);
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ s3Key: targetKey }));
  });
});

test('a rollback keeps the original-path header that the shared cache policy of the deployed release has', async () => {
  const policyId = cfLogicalNames.cloudfrontDefaultCachePolicy('DefDynamic');
  const policyWith = (Headers: string[]) => ({
    Type: 'AWS::CloudFront::CachePolicy',
    Properties: {
      CachePolicyConfig: {
        ParametersInCacheKeyAndForwardedToOrigin: { HeadersConfig: { HeaderBehavior: 'whitelist', Headers } }
      }
    }
  });
  const put = spyOn(awsSdkManager.s3, 'putObject').mockResolvedValue({} as never);
  const remove = spyOn(awsSdkManager.s3, 'deleteObject').mockResolvedValue({} as never);
  const before = templateManager.oldTemplate;
  try {
    for (const deployedHeaders of [['Authorization'], ['Authorization', 'x-stacktape-original-uri']]) {
      template = { Resources: { [policyId]: policyWith(['Authorization']) } };
      templateManager.oldTemplate = { Resources: { [policyId]: policyWith(deployedHeaders) } };
      const { template: restored } = await manager.prepareRollbackTemplate('v000001', 'v000004');
      expect(restored.Resources[policyId]).toEqual(policyWith(deployedHeaders));
      expect(String(put.mock.calls.at(-1)?.[0].body).includes('x-stacktape-original-uri')).toBe(
        deployedHeaders.length === 2
      );
    }
  } finally {
    templateManager.oldTemplate = before;
    put.mockRestore();
    remove.mockRestore();
  }
});

describe('a rollback and the identities CDNs read their buckets with', () => {
  const REGIONAL = 'WebServerFunctionCdnCloudFrontOriginAccessIdentity';
  const EDGE = 'WebBucketCdnCloudFrontOriginAccessIdentity';
  const identity = (Comment: unknown) => ({
    Type: 'AWS::CloudFront::CloudFrontOriginAccessIdentity' as const,
    Properties: { CloudFrontOriginAccessIdentityConfig: { Comment } }
  });
  const readBy = (id: string) => ({
    Type: 'AWS::CloudFront::Distribution' as const,
    Properties: { DistributionConfig: { Origins: [{ 'Fn::Join': ['', ['origin-access-identity/', { Ref: id }]] }] } }
  });
  /** A release with a Next.js web and what a customer added: references in every form, and texts that are none. */
  const release = (
    siteIdentity: string,
    comment: string,
    customerBucket: string,
    customerIdentity: string
  ): CloudFormationTemplate => ({
    Resources: {
      [siteIdentity]: identity(comment),
      WebCdnDistribution0: readBy(siteIdentity),
      WebBucketBucketPolicy: {
        Type: 'AWS::S3::BucketPolicy',
        DependsOn: ['WebBucketBucket', siteIdentity],
        Properties: { Principal: { 'Fn::GetAtt': [siteIdentity, 'S3CanonicalUserId'] } }
      },
      Reader: {
        Type: 'AWS::SSM::Parameter',
        DependsOn: siteIdentity,
        Properties: {
          Value: {
            'Fn::Sub': [
              `\${${siteIdentity}} \${${siteIdentity}.Id} \${!${EDGE}} ${EDGE} \${User}`,
              { User: { 'Fn::GetAtt': `${siteIdentity}.S3CanonicalUserId` } }
            ]
          }
        }
      },
      [customerBucket]: { Type: 'AWS::S3::Bucket' },
      [customerIdentity]: identity({ Ref: customerBucket }),
      AssetsCdn: readBy(customerIdentity),
      Note: {
        Type: 'AWS::SSM::Parameter',
        Properties: { Value: `/assets/images ${EDGE}`, Data: { Ref: EDGE, Text: EDGE }, List: [EDGE] }
      }
    },
    Outputs: { Identity: { Value: { Ref: siteIdentity } }, StackInfoMap: { Value: `{"${EDGE}":{}}` } }
  });

  const rollBack = async (source: CloudFormationTemplate, deployed: CloudFormationTemplate, webType: string) => {
    const put = spyOn(awsSdkManager.s3, 'putObject').mockResolvedValue({} as never);
    const remove = spyOn(awsSdkManager.s3, 'deleteObject').mockResolvedValue({} as never);
    const before = { template: templateManager.oldTemplate, stackInfo: deployedStackOverviewManager.stackInfoMap };
    try {
      template = structuredClone(source);
      templateManager.oldTemplate = deployed;
      deployedStackOverviewManager.stackInfoMap = { resources: { web: { resourceType: webType } } } as never;
      const { Resources, Outputs } = (await manager.prepareRollbackTemplate('v000001', 'v000004')).template;
      return JSON.stringify({ Resources, Outputs: { ...Outputs, [outputNames.deploymentVersion()]: undefined } });
    } finally {
      templateManager.oldTemplate = before.template;
      deployedStackOverviewManager.stackInfoMap = before.stackInfo;
      put.mockRestore();
      remove.mockRestore();
    }
  };

  test('the CDN of a Next.js web keeps its identity, and nothing else changes', async () => {
    const source = release(EDGE, 'older', 'LegacyBucket', 'LegacyIdentity');
    const deployed = release(REGIONAL, 'deployed', 'StaticBucket', 'assets');
    expect(await rollBack(source, deployed, 'nextjs-web')).toBe(
      JSON.stringify(release(REGIONAL, 'older', 'LegacyBucket', 'LegacyIdentity'))
    );
  });

  test.each([
    ['the bucket and the identity', 'LegacyBucket'],
    ['only the identity', 'StaticBucket']
  ])("a customer's own CDN that changes %s is restored as it was", async (_, legacyBucket) => {
    const older = release(EDGE, 'site', legacyBucket, 'LegacyIdentity');
    const newer = release(EDGE, 'site', 'StaticBucket', 'assets');
    expect(await rollBack(older, newer, 'nextjs-web')).toBe(JSON.stringify(older));
    expect(await rollBack(newer, older, 'nextjs-web')).toBe(JSON.stringify(newer));
  });

  test('identities with these names in a stack without a Next.js web are left alone', async () => {
    const source = release(EDGE, 'older', 'StaticBucket', 'assets');
    expect(await rollBack(source, release(REGIONAL, 'deployed', 'StaticBucket', 'assets'), 'bucket')).toBe(
      JSON.stringify(source)
    );
  });
});
