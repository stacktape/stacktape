import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import {
  GetFunctionCommand,
  GetFunctionConfigurationCommand,
  LambdaClient,
  ListTagsCommand,
  TagResourceCommand,
  UntagResourceCommand
} from '@aws-sdk/client-lambda';
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { globalStateManager } from '@application-services/global-state-manager';
import { configManager } from '@domain-services/config-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { templateManager } from '@domain-services/template-manager';
import { tagNames } from '@stacktape/naming/tag-names';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { getTagValue } from './shared-layers';
import { deploymentArtifactManager as manager } from './index';

/**
 * CloudFormation deployed release A. A fast deployment then put release B on the function, and its tags say so. The
 * sources are back at A, whose object is still stored, and the template that deployed A already names it.
 */
const STORED_A = 'api/v000001-aaaa.zip';
const LIVE_TAGS = { [tagNames.codeDigest()]: 'bbbb', [tagNames.artifactDigest()]: 'bbbb', team: 'payments' };
const denied = (action: string) =>
  Object.assign(new Error(`not authorized to perform: ${action}`), { name: 'AccessDeniedException' });

let refused: { getFunction?: 'call' | 'tags' | 'missing'; listTags?: boolean };
let writes: { tagged: Record<string, string>; untagged: string[] };
const spies: { mockRestore: () => void }[] = [];
const overrides: [object, string][] = [];
const override = (target: object, key: string, value: unknown) => {
  Object.defineProperty(target, key, { configurable: true, value });
  overrides.push([target, key]);
};

const templateWithCode = (s3Key: string, digest = 'aaaa'): CloudFormationTemplate =>
  ({
    Resources: {
      ApiFunction: {
        Type: 'AWS::Lambda::Function',
        Properties: {
          Code: { S3Bucket: 'bucket', S3Key: s3Key },
          Tags: [
            { Key: tagNames.codeDigest(), Value: digest },
            { Key: tagNames.artifactDigest(), Value: digest }
          ]
        }
      }
    }
  }) as never;

const answer = async (command: unknown): Promise<unknown> => {
  const arn = 'arn:aws:lambda:eu-west-1:123456789012:function:shop-dev-api';
  if (command instanceof GetFunctionCommand) {
    if (refused.getFunction === 'missing') {
      throw Object.assign(new Error('Function not found'), { name: 'ResourceNotFoundException' });
    }
    if (refused.getFunction === 'call') throw denied('lambda:GetFunction');
    const Configuration = { FunctionArn: arn };
    return refused.getFunction === 'tags'
      ? { Configuration, TagsError: { ErrorCode: 'AccessDeniedException', Message: 'not authorized' } }
      : { Configuration, Tags: LIVE_TAGS };
  }
  if (command instanceof GetFunctionConfigurationCommand) return { FunctionArn: arn };
  if (command instanceof ListTagsCommand) {
    if (refused.getFunction === 'missing') {
      throw Object.assign(new Error('Function not found'), { name: 'ResourceNotFoundException' });
    }
    expect(command.input.Resource).toBe(arn);
    if (refused.listTags) throw denied('lambda:ListTags');
    return { Tags: LIVE_TAGS };
  }
  if (command instanceof TagResourceCommand) return void Object.assign(writes.tagged, command.input.Tags);
  if (command instanceof UntagResourceCommand) return void writes.untagged.push(...(command.input.TagKeys ?? []));
  throw new Error('Unexpected Lambda request.');
};

beforeEach(() => {
  refused = {};
  writes = { tagged: {}, untagged: [] };
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  globalStateManager.rawCommands = ['deploy'];
  globalStateManager.rawArgs = { region: 'eu-west-1' };
  override(globalStateManager, 'targetAwsAccountId', '123456789012');
  override(configManager, 'allLambdasToUpload', [
    { name: 'api', artifactName: 'api', cfLogicalName: 'ApiFunction', resourceName: 'shop-dev-api' }
  ]);
  override(stackManager, 'nextVersion', 'v000003');
  templateManager.oldTemplate = templateWithCode(STORED_A);
  manager.previousObjects = [{ name: 'api', version: 'v000001', digest: 'aaaa', type: 'user-lambda', s3Key: STORED_A }];
  manager.setPackagingSource({
    getPackagingOutputForJob: () => ({ artifactPath: '/build/api.zip', digest: 'aaaa', skipped: true }),
    getLayerNumbersForLambda: () => [],
    getLayerArtifact: () => undefined
  } as never);
  spies.push(
    // The client's own overloads leave no single signature to mock.
    spyOn(LambdaClient.prototype as { send: (command: unknown) => Promise<unknown> }, 'send').mockImplementation(
      answer
    ),
    spyOn(awsSdkManager.cloudFormation, 'getDetails').mockResolvedValue({
      StackName: 'shop-dev',
      StackStatus: 'UPDATE_COMPLETE'
    } as never),
    spyOn(awsSdkManager.cloudFormation, 'getResources').mockImplementation(async () => [
      {
        LogicalResourceId: 'ApiFunction',
        PhysicalResourceId: 'shop-dev-api',
        ResourceType: 'AWS::Lambda::Function',
        ResourceStatus: 'UPDATE_COMPLETE',
        LastUpdatedTimestamp: new Date(0)
      }
    ])
  );
});
afterEach(() => {
  spies.splice(0).forEach((spy) => spy.mockRestore());
  for (const [target, key] of overrides.splice(0)) delete (target as Record<string, unknown>)[key];
});

const readStack = async () => {
  await stackManager.refetchStackDetails('shop-dev');
  return stackManager.existingStackResources[0]?.tags;
};
const uploadInfo = () =>
  manager.getLambdaS3UploadInfo({
    artifactName: 'api',
    packaging: { type: 'js-bundle', properties: { entryfilePath: 'api.ts' } }
  });

describe('a role that may read the tags with ListTags only', () => {
  test.each(['call', 'tags'] as const)('reads them with ListTags when GetFunction refuses the %s', async (refusal) => {
    refused = { getFunction: refusal };
    expect(getTagValue(await readStack(), tagNames.codeDigest())).toBe('bbbb');
    expect(getTagValue(await readStack(), 'team')).toBe('payments');
  });

  test('gets the configuration and the tags separately', async () => {
    refused = { getFunction: 'call' };
    expect(await awsSdkManager.lambda.getFunctionWithTags({ lambdaResourceName: 'shop-dev-api' })).toMatchObject({
      tags: LIVE_TAGS
    });
  });
});

describe('a function whose tags cannot be read at all', () => {
  beforeEach(() => {
    refused = { getFunction: 'call', listTags: true };
  });

  test('gets its code again instead of being taken for current', async () => {
    await readStack();
    expect(uploadInfo()).toMatchObject({ s3Key: 'api/v000003-aaaa.zip', copyFromS3Key: STORED_A });
  });

  test('is not tagged as running code that CloudFormation was not asked to deploy', async () => {
    await readStack();
    await manager.repairFunctionTags(templateWithCode(STORED_A));
    expect(writes).toEqual({ tagged: {}, untagged: [] });
  });

  test('is tagged once CloudFormation replaced its code', async () => {
    await readStack();
    await manager.repairFunctionTags(templateWithCode('api/v000003-aaaa.zip'));
    expect(writes).toEqual({
      tagged: { [tagNames.codeDigest()]: 'aaaa', [tagNames.artifactDigest()]: 'aaaa' },
      untagged: []
    });
  });
});

/**
 * A deployment that stopped after its uploads recorded no release, so the next one has the same version. Its object is
 * stored under exactly the key this deployment would copy it to, and S3 refuses to copy an object to itself.
 */
test('code that an interrupted deployment already uploaded is deployed from there, not copied onto itself', async () => {
  const uploaded = 'api/v000003-aaaa.zip';
  manager.previousObjects.push({
    name: 'api',
    version: 'v000003',
    digest: 'aaaa',
    type: 'user-lambda',
    s3Key: uploaded
  });
  override(configManager, 'uptimeProberUploadArtifacts', []);
  override(configManager, 'allLambdasToUpload', [
    {
      name: 'api',
      artifactName: 'api',
      cfLogicalName: 'ApiFunction',
      resourceName: 'shop-dev-api',
      packaging: { type: 'js-bundle', properties: { entryfilePath: 'api.ts' } }
    }
  ]);
  await readStack();
  expect(uploadInfo()).toMatchObject({ s3Key: uploaded, digest: 'aaaa', alreadyUploaded: true });
  expect(manager.getLambdasToUpload()).toEqual([]);
  // The cleanup of old artifacts keeps it.
  expect(manager.previouslyUploadedS3KeysUsedInDeployment).toContain(uploaded);
});

test('other code that an interrupted deployment uploaded under the same version is not used', async () => {
  const other = 'api/v000003-cccc.zip';
  manager.previousObjects.push({ name: 'api', version: 'v000003', digest: 'cccc', type: 'user-lambda', s3Key: other });
  await readStack();
  expect(uploadInfo()).toMatchObject({ s3Key: 'api/v000003-aaaa.zip', copyFromS3Key: STORED_A });
});

test('a function deleted outside CloudFormation has no unknown code', async () => {
  refused = { getFunction: 'missing' };
  expect(await readStack()).toBeUndefined();
  expect(uploadInfo()).toMatchObject({ s3Key: STORED_A, alreadyUploaded: true });
});

test('tags that are not a plain list are left alone', async () => {
  await readStack();
  const template = templateWithCode(STORED_A);
  (template.Resources.ApiFunction.Properties as Record<string, unknown>).Tags = { 'Fn::If': ['Prod', [], []] };
  await manager.repairFunctionTags(template);
  expect(writes).toEqual({ tagged: {}, untagged: [] });
});
