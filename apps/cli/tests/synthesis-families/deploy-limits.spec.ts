import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { synthesizeFixture } from '../characterization/synthesis-fixture';
import { at, optionalAt } from '../../scripts/support/json-path';

const fixturesDir = join(import.meta.dir, 'fixtures');
const identity = { projectName: 'limits', stage: 'test', accountId: '123456789999', region: 'eu-west-1' } as const;
const boundary = 'arn:aws:iam::123456789999:policy/stacktape-abc123-limits';

// A function, a container service and an edge function: roles from resources, from the stack itself and from the
// service Lambda that creates edge-function roles while deploying.
const resources = {
  api: {
    type: 'function',
    properties: { packaging: { type: 'js-bundle', properties: { entryfilePath: './src/handler.ts' } } }
  },
  worker: {
    type: 'worker-service',
    properties: {
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/worker.ts' } },
      resources: { cpu: 0.25, memory: 512 }
    }
  },
  addHeader: {
    type: 'edge-lambda-function',
    properties: { packaging: { type: 'js-bundle', properties: { entryfilePath: './src/handler.ts' } } }
  },
  site: {
    type: 'hosting-bucket',
    properties: { uploadDirectoryPath: './src', edgeFunctions: { onResponse: 'addHeader' } }
  }
};

const synthesize = (permissionsBoundaryArn?: string) =>
  synthesizeFixture({
    compiledConfig: { config: { resources } } as never,
    workingDir: fixturesDir,
    identity,
    consoleConnected: false,
    permissionsBoundaryArn
  }) as Promise<CloudFormationTemplate>;

const roles = (template: CloudFormationTemplate) =>
  Object.entries(template.Resources).filter(([, resource]) => resource.Type === 'AWS::IAM::Role');

const serviceLambdaEnvironment = (template: CloudFormationTemplate) =>
  optionalAt(
    Object.values(template.Resources).find(
      (resource) =>
        resource.Type === 'AWS::Lambda::Function' &&
        JSON.stringify(optionalAt(resource.Properties, 'Environment') ?? {}).includes('STP_')
    ),
    'Properties',
    'Environment',
    'Variables'
  ) ?? {};

const edgeFunctionBoundaries = (template: Awaited<ReturnType<typeof synthesize>>) =>
  Object.values(template.Resources).flatMap((resource) => {
    const edgeLambda = optionalAt(resource.Properties, 'edgeLambda');
    return edgeLambda ? [at(edgeLambda, 'permissionsBoundaryArn')] : [];
  });

describe("an AWS account where Stacktape's access is limited", () => {
  test('every role of the stack carries the connection boundary, and the service Lambda knows it', async () => {
    const template = await synthesize(boundary);
    expect(roles(template).length).toBeGreaterThan(3);
    for (const [name, role] of roles(template)) {
      expect({ name, boundary: at(role.Properties, 'PermissionsBoundary') }).toEqual({ name, boundary });
    }
    expect(at(serviceLambdaEnvironment(template), 'STP_PERMISSIONS_BOUNDARY')).toBe(boundary);
    // The edge function's role is made by the service Lambda: the boundary is a property, so a new one updates the role.
    expect(edgeFunctionBoundaries(template)).toEqual([boundary, boundary]);
  });

  test('without limits no role gets a boundary', async () => {
    const template = await synthesize();
    for (const [, role] of roles(template)) expect(at(role.Properties, 'PermissionsBoundary')).toBeUndefined();
    expect(at(serviceLambdaEnvironment(template), 'STP_PERMISSIONS_BOUNDARY')).toBeUndefined();
    expect(edgeFunctionBoundaries(template)).toEqual([undefined, undefined]);
  });
});
