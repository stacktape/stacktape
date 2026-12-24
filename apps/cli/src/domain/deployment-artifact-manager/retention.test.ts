import { compareCodeUnits } from '@utils/misc';
import { describe, expect, test } from 'bun:test';
import type { DeploymentArtifactUsage } from './retention';
import {
  artifactsNamedByTemplate,
  keepImagesInUse,
  keepLayersOfRetainedReleases,
  selectObsoleteArtifacts
} from './retention';

const noUsage: DeploymentArtifactUsage = {
  uploadedObjects: [],
  uploadedImages: [],
  reusedS3Keys: [],
  reusedImageTags: [],
  versionsToKeepPerName: 3,
  registryCacheTags: []
};

const objectArtifact = (name: string, version: string) => ({
  name,
  version,
  s3Key: `${name}/${version}.zip`
});
const imageArtifact = (name: string, version: string) => ({ name, version, tag: `${name}--${version}` });
const namesOf = (artifacts: { s3Key?: string; tag?: string }[]) =>
  artifacts
    .map((artifact) => artifact.s3Key ?? artifact.tag ?? '')
    .toSorted((left, right) => compareCodeUnits(left, right));

describe('what a deployment may delete', () => {
  test('keeps the newest versions of each artifact and drops the rest', () => {
    const artifacts = ['v1', 'v2', 'v3', 'v4', 'v5'].map((version) => objectArtifact('api', version));

    expect(namesOf(selectObsoleteArtifacts({ artifacts, usage: noUsage }))).toEqual(['api/v1.zip', 'api/v2.zip']);
  });

  test('counts versions per artifact name, not across the stack', () => {
    const artifacts = [
      ...['v1', 'v2', 'v3', 'v4'].map((version) => objectArtifact('api', version)),
      ...['v3', 'v4'].map((version) => objectArtifact('worker', version))
    ];

    expect(namesOf(selectObsoleteArtifacts({ artifacts, usage: noUsage }))).toEqual(['api/v1.zip']);
  });

  test('the same protection applies to container images', () => {
    const artifacts = ['v1', 'v2', 'v3', 'v4'].map((version) => imageArtifact('api', version));
    const usage = { ...noUsage, reusedImageTags: ['api--v1'] };

    expect(namesOf(selectObsoleteArtifacts({ artifacts, usage }))).toEqual([]);
  });

  test('a version uploaded now takes a slot from the history rather than growing it', () => {
    // The listing is read before the uploads, so without this the kept count would drift up by one on every deploy
    // that changed something.
    const artifacts = ['v1', 'v2', 'v3', 'v4'].map((version) => objectArtifact('api', version));
    const withUpload = { ...noUsage, uploadedObjects: [{ s3Key: 'api/v5.zip', name: 'api' }] };

    expect(namesOf(selectObsoleteArtifacts({ artifacts, usage: noUsage }))).toEqual(['api/v1.zip']);
    expect(namesOf(selectObsoleteArtifacts({ artifacts, usage: withUpload }))).toEqual(['api/v1.zip', 'api/v2.zip']);
  });

  describe('several attempts at one version take one slot', () => {
    const usage = { ...noUsage, versionsToKeepPerName: 2 };
    const stored = (...keys: string[]) =>
      keys.map((s3Key) => ({ name: s3Key.split('/')[0], version: s3Key.split(/[/.-]/)[1], s3Key }));

    test('when a retry reuses the file of one of them', () => {
      const artifacts = stored('api/v1-a.zip', 'api/v2-b.zip', 'api/v3-c.zip', 'api/v3-d.zip');

      expect(
        namesOf(selectObsoleteArtifacts({ artifacts, usage: { ...usage, reusedS3Keys: ['api/v3-d.zip'] } }))
      ).toEqual(['api/v1-a.zip']);
    });

    test('when the retry uploads other code or writes the template again', () => {
      const artifacts = stored(
        'api/v1-a.zip',
        'api/v2-b.zip',
        'api/v3-c.zip',
        'tpl/v1.yml',
        'tpl/v2.yml',
        'tpl/v3.yml'
      );
      const uploadedObjects = [
        { name: 'api', s3Key: 'api/v3-d.zip' },
        { name: 'tpl', s3Key: 'tpl/v3.yml' }
      ];

      expect(namesOf(selectObsoleteArtifacts({ artifacts, usage: { ...usage, uploadedObjects } }))).toEqual([
        'api/v1-a.zip',
        'tpl/v1.yml'
      ]);
    });

    test('for container images', () => {
      const artifacts = ['v1', 'v2', 'v3'].map((version) => ({ name: 'web', version, tag: `web--old--${version}` }));
      const uploadedImages = [{ name: 'web', tag: 'web--new--v3' }];

      expect(namesOf(selectObsoleteArtifacts({ artifacts, usage: { ...usage, uploadedImages } }))).toEqual([
        'web--old--v1'
      ]);
    });
  });
});

describe('shared layers of retained releases', () => {
  const bucket = 'stp-deployment-bucket-abc123';
  const layerOf = (s3Key: string) => ({
    Resources: {
      SharedChunkLayer1: {
        Type: 'AWS::Lambda::LayerVersion',
        Properties: { Content: { S3Bucket: bucket, S3Key: s3Key } }
      }
    }
  });

  test('a layer the hash-ordered window drops stays while a retained release uses it', () => {
    // previousVersionsToKeep: 1 keeps releases v2 and v3. Their layers are `b…` and `f…`; the window over hashes
    // keeps `f…` and `e…` and would drop `b…`, which v2 still needs.
    const artifacts = ['a1', 'b2', 'e5', 'f6'].map((hash) => ({
      name: 'shared-layer-1',
      version: hash,
      s3Key: `shared-layer-1/${hash}.zip`
    }));
    const obsolete = selectObsoleteArtifacts({
      artifacts,
      usage: { ...noUsage, versionsToKeepPerName: 2, reusedS3Keys: ['shared-layer-1/f6.zip'] }
    });
    expect(namesOf(obsolete)).toEqual(['shared-layer-1/a1.zip', 'shared-layer-1/b2.zip']);

    const kept = keepLayersOfRetainedReleases({
      obsolete,
      retainedTemplates: [layerOf('shared-layer-1/b2.zip'), layerOf('shared-layer-1/f6.zip')],
      deploymentBucketName: bucket
    });

    expect(namesOf(kept)).toEqual(['shared-layer-1/a1.zip']);
  });
});

describe('images in use', () => {
  const repositoryUrl = '123456789012.dkr.ecr.eu-west-1.amazonaws.com/repo';
  // After several code swaps the service still runs the v000003 image, now outside the retention window.
  const stored = [
    { tag: 'api--v000003--aaa', dockerDigest: 'sha256:running' },
    { tag: '', dockerDigest: 'sha256:running' },
    { tag: 'api--v000004--bbb', dockerDigest: 'sha256:old' },
    { tag: '', dockerDigest: 'sha256:orphan' }
  ];

  test('keeps the image a running task revision pulls, including its untagged digest entry', () => {
    expect(
      keepImagesInUse({
        obsolete: stored,
        imagesInUse: [`${repositoryUrl}:api--v000003--aaa`, 'public.ecr.aws/other:tag'],
        repositoryUrl,
        storedImages: stored
      })
    ).toEqual([
      { tag: 'api--v000004--bbb', dockerDigest: 'sha256:old' },
      { tag: '', dockerDigest: 'sha256:orphan' }
    ]);
  });

  test('keeps an image referenced by digest and deletes everything when nothing runs from the repository', () => {
    expect(
      keepImagesInUse({
        obsolete: stored,
        imagesInUse: [`${repositoryUrl}@sha256:orphan`],
        repositoryUrl,
        storedImages: stored
      }).map(({ dockerDigest }) => dockerDigest)
    ).toEqual(['sha256:running', 'sha256:running', 'sha256:old']);
    expect(keepImagesInUse({ obsolete: stored, imagesInUse: [], repositoryUrl, storedImages: stored })).toEqual(stored);
  });
});

describe('artifacts the deployed template names', () => {
  const repositoryUrl = '123456789012.dkr.ecr.eu-west-1.amazonaws.com/deployment';
  const template = {
    Resources: {
      Api: {
        Type: 'AWS::Lambda::Function',
        Properties: { Code: { S3Bucket: 'deployment-bucket', S3Key: 'api/v1.zip' }, Handler: 'index.handler' }
      },
      Layer: { Type: 'AWS::Lambda::LayerVersion', Properties: { Content: { S3Key: 'shared-layer-1/v1.zip' } } },
      Task: {
        Type: 'AWS::ECS::TaskDefinition',
        Properties: {
          ContainerDefinitions: [
            { Image: `${repositoryUrl}:web--v1` },
            { Image: 'public.ecr.aws/docker/library/busybox:latest' }
          ]
        }
      }
    }
  };

  test('names the S3 keys and the images in the stack repository, wherever they sit', () => {
    const named = artifactsNamedByTemplate({ template, repositoryUrl });
    expect(named.s3Keys).toEqual(expect.arrayContaining(['api/v1.zip', 'shared-layer-1/v1.zip']));
    expect(named.images).toEqual([`${repositoryUrl}:web--v1`]);
  });

  // Fast deployments moved api and web far past the window; CloudFormation still runs the v1 template.
  test('keeps what the template names once fast deployments pushed it out of the window', () => {
    const versions = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'];
    const named = artifactsNamedByTemplate({ template, repositoryUrl });
    const obsolete = selectObsoleteArtifacts({
      artifacts: versions.map((version) => objectArtifact('api', version)),
      usage: { ...noUsage, reusedS3Keys: named.s3Keys }
    });
    expect(namesOf(obsolete)).toEqual(['api/v2.zip', 'api/v3.zip']);
    const stored = versions.map((version) => ({ ...imageArtifact('web', version), dockerDigest: `sha256:${version}` }));
    const obsoleteImages = keepImagesInUse({
      obsolete: selectObsoleteArtifacts({ artifacts: stored, usage: noUsage }),
      imagesInUse: named.images,
      repositoryUrl,
      storedImages: stored
    });
    expect(namesOf(obsoleteImages)).toEqual(['web--v2', 'web--v3']);
  });

  // A prebuilt image pinned by digest; ECR deletes the manifest together with its last tag.
  test('keeps every tag of an image the template pins by digest', () => {
    const pinned = {
      Resources: {
        Task: {
          Type: 'AWS::ECS::TaskDefinition',
          Properties: { ContainerDefinitions: [{ Image: `${repositoryUrl}@sha256:pinned` }] }
        }
      }
    };
    const stored = [
      { name: '', version: '', tag: 'stable', dockerDigest: 'sha256:pinned' },
      { name: '', version: '', tag: 'old', dockerDigest: 'sha256:old' }
    ];
    const obsolete = selectObsoleteArtifacts({ artifacts: stored, usage: noUsage });
    expect(namesOf(obsolete)).toEqual(['old', 'stable']);
    expect(
      keepImagesInUse({
        obsolete,
        imagesInUse: artifactsNamedByTemplate({ template: pinned, repositoryUrl }).images,
        repositoryUrl,
        storedImages: stored
      }).map(({ tag }) => tag)
    ).toEqual(['old']);
  });
});
