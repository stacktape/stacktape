/**
 * CloudFormation publishes a CloudFront function as soon as it updates it. An SSR web's routing function sends some
 * server paths to the bucket first, and the server function then receives the bucket key with the original path in a
 * header that only the current server code reads. A stack upgraded from 4.1.0 answered those paths, `/` among them,
 * with 404 until the server function updated, so the routing function must update after the server function and its
 * URL.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  AstroWeb,
  defineConfig,
  NuxtWeb,
  RemixWeb,
  SolidStartWeb,
  SvelteKitWeb,
  TanStackWeb
} from '@stacktape/config-authoring';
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
const webs: Record<string, ResourceClass> = {
  astro: AstroWeb as ResourceClass,
  nuxt: NuxtWeb as ResourceClass,
  sveltekit: SvelteKitWeb as ResourceClass,
  solidstart: SolidStartWeb as ResourceClass,
  tanstack: TanStackWeb as ResourceClass,
  remix: RemixWeb as ResourceClass
};

describe('SSR web update order', () => {
  test.each(Object.keys(webs))('the %s routing function updates after the server function', async (name) => {
    const Class = webs[name]!;
    const compiledConfig = defineConfig(
      () => ({ resources: { web: new Class({ appDirectory: './web' } as never) } }) as never
    )(authoringParams);
    const template: CloudFormationTemplate = await synthesizeFixture({ compiledConfig, workingDir: fixturesDir });
    const [routingFunction] = Object.values(template.Resources).filter(
      (resource) => resource.Type === 'AWS::CloudFront::Function'
    );
    expect(routingFunction?.DependsOn).toEqual(
      expect.arrayContaining(['WebServerFunctionFunction', 'WebServerFunctionUrl'])
    );
  });
});
