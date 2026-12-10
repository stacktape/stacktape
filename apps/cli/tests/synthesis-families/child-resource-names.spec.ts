/**
 * `overrides` and `transforms` name child resources by friendly keys (`lambda`, `bucket`, `cloudfrontDistribution`)
 * that `@stacktape/config-authoring` maps to CloudFormation logical IDs. A client found that every key of an Astro web
 * mapped to an ID the template did not contain: the children of a web's server function and bucket are named after
 * those nested resources (`WebServerFunctionFunction`, not `WebFunction`). This test maps every key the authoring
 * package offers for the website resource types and checks that each one names a resource of the real synthesis.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  AstroWeb,
  Bucket,
  defineConfig,
  HostingBucket,
  LambdaFunction,
  NextjsWeb,
  NuxtWeb,
  RemixWeb,
  SolidStartWeb,
  SvelteKitWeb,
  TanStackWeb
} from '@stacktape/config-authoring';
import { CHILD_RESOURCES } from '../../../../packages/config-authoring/src/child-resources';
import { synthesizeFixture } from '../characterization/synthesis-fixture';

const fixturesDir = join(import.meta.dir, 'fixtures');
const authoringParams = {
  projectName: 'characterization',
  stage: 'baseline',
  region: 'eu-west-1',
  cliArgs: {} as never,
  command: 'synth' as const,
  awsProfile: '',
  user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
};

type ResourceClass = new (properties: never) => object;
const web = { appDirectory: './web' };
const resources: Record<string, { type: string; Class: ResourceClass; properties: Record<string, unknown> }> = {
  astro: { type: 'astro-web', Class: AstroWeb as ResourceClass, properties: web },
  nuxt: { type: 'nuxt-web', Class: NuxtWeb as ResourceClass, properties: web },
  sveltekit: { type: 'sveltekit-web', Class: SvelteKitWeb as ResourceClass, properties: web },
  solidstart: { type: 'solidstart-web', Class: SolidStartWeb as ResourceClass, properties: web },
  tanstack: { type: 'tanstack-web', Class: TanStackWeb as ResourceClass, properties: web },
  remix: { type: 'remix-web', Class: RemixWeb as ResourceClass, properties: web },
  nextjs: { type: 'nextjs-web', Class: NextjsWeb as ResourceClass, properties: web },
  site: {
    type: 'hosting-bucket',
    Class: HostingBucket as ResourceClass,
    properties: { uploadDirectoryPath: './web', hostingContentType: 'static-website' }
  },
  files: { type: 'bucket', Class: Bucket as ResourceClass, properties: { cdn: { enabled: true } } },
  fn: {
    type: 'function',
    Class: LambdaFunction as ResourceClass,
    properties: {
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/handler.ts' } },
      url: { enabled: true },
      cdn: { enabled: true }
    }
  }
};

const compile = (name: string, overrides?: Record<string, object>) => {
  const { Class, properties } = resources[name]!;
  const resource = new Class({ ...properties, ...(overrides ? { overrides } : {}) } as never);
  return defineConfig(() => ({ resources: { [name]: resource } }) as never)(authoringParams);
};

/**
 * Keys whose resource this configuration does not create. Each is a child the resource type creates only with another
 * setting, such as Next.js's edge function or a bucket's versioning.
 */
const NOT_CREATED_HERE: Record<string, string[]> = {
  nextjs: ['customResourceEdgeLambda', 'sqsQueuePolicy'],
  fn: [
    'lambdaInvokeConfig',
    'lambdaVersionPublisherCustomResource',
    'codeDeployDeploymentGroup',
    'lambdaStpAlias',
    'cloudfrontOriginAccessIdentity'
  ]
};

/** Maps every resolvable child-resource key of a resource to the logical ID the authoring package gives it. */
const mapKeys = (name: string) => {
  const { type } = resources[name]!;
  const keys = (CHILD_RESOURCES[type as keyof typeof CHILD_RESOURCES] ?? [])
    .filter(({ unresolvable }) => !unresolvable)
    .map(({ logicalName }) => logicalName.name)
    .filter((key) => !NOT_CREATED_HERE[name]?.includes(key));
  const overrides = Object.fromEntries(keys.map((key) => [key, { [`marker-${key}`]: true }]));
  const compiled = compile(name, overrides);
  const mapped = (compiled.config.resources as Record<string, { overrides: Record<string, object> }>)[name]!.overrides;
  const logicalIdByKey = Object.fromEntries(
    Object.entries(mapped).map(([logicalId, value]) => [Object.keys(value)[0]!.replace('marker-', ''), logicalId])
  );
  return { keys, logicalIdByKey };
};

describe('child resource keys of website resources', () => {
  test.each(Object.keys(resources))('every key of %s names a resource of its template', async (name) => {
    const { keys, logicalIdByKey } = mapKeys(name);
    expect(keys.length).toBeGreaterThan(0);
    const template: CloudFormationTemplate = await synthesizeFixture({
      compiledConfig: compile(name),
      workingDir: fixturesDir
    });
    const missing = keys
      .map((key) => ({ key, logicalId: logicalIdByKey[key] }))
      .filter(({ logicalId }) => !logicalId || !template.Resources[logicalId]);
    expect({ name, missing }).toEqual({ name, missing: [] });
  });
});
