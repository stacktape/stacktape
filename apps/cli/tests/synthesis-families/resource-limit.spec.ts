/**
 * Error tracking is on by default in Stacktape 4 and adds a log subscription filter per function, plus one shared
 * permission. A Stacktape 3 stack close to CloudFormation's 500-resource limit can cross it on its first v4 deploy, so
 * the limit error says how many resources error tracking added and how to turn it off.
 */
import { describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { tuiManager } from '@application-services/tui-manager';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { templateManager } from '@domain-services/template-manager';
import { cloudfrontPolicyLimitWarnings } from '../../src/domain/template-manager/resource-limit';
import { synthesizeFixture } from '../characterization/synthesis-fixture';

const FUNCTIONS = 10;

const nearLimitConfig = ({ handles, errorTracking }: { handles: number; errorTracking?: { enabled: boolean } }) => ({
  ...(errorTracking && { deploymentConfig: { errorTracking } }),
  resources: Object.fromEntries(
    Array.from({ length: FUNCTIONS }, (_, index) => [
      `fn${index}`,
      {
        type: 'function',
        properties: { packaging: { type: 'js-bundle', properties: { entryfilePath: './src/handler.ts' } } }
      }
    ])
  ),
  cloudformationResources: Object.fromEntries(
    Array.from({ length: handles }, (_, index) => [
      `Handle${index}`,
      { Type: 'AWS::CloudFormation::WaitConditionHandle' }
    ])
  )
});

const synthesize = (config: ReturnType<typeof nearLimitConfig>) =>
  synthesizeFixture({
    compiledConfig: { config, transforms: {} } as never,
    workingDir: join(import.meta.dir, 'fixtures')
  });

describe('CloudFormation resource limit', () => {
  test('names the resources error tracking added and the setting that removes them', async () => {
    const withoutTracking = await synthesize(nearLimitConfig({ handles: 0, errorTracking: { enabled: false } }));
    const handles = 500 - Object.keys(withoutTracking.Resources).length;

    const atLimit = await synthesize(nearLimitConfig({ handles, errorTracking: { enabled: false } }));
    expect(Object.keys(atLimit.Resources)).toHaveLength(500);

    const error = await synthesize(nearLimitConfig({ handles })).then(
      () => undefined,
      (failure: unknown) => failure as { code?: string; message: string; hints: string[] }
    );
    expect(error?.code).toBe('CLOUDFORMATION_RESOURCE_LIMIT_EXCEEDED');
    // One subscription filter per function plus the shared permission.
    expect(error?.message).toContain(
      `This template contains ${500 + FUNCTIONS + 1}, ${FUNCTIONS + 1} of them added by error tracking.`
    );
    expect(error?.hints.join('\n')).toContain('Without it, this template has 500 resources, within the limit.');
    expect(error?.hints.join('\n')).toContain('`deploymentConfig.errorTracking.enabled: false`');
    expect(error?.hints.join('\n')).toContain('`deploymentConfig.errorTracking.stages: [...]`');
  });
});

describe('CloudFront policy limit', () => {
  const templateWith = (names: string[], type = 'AWS::CloudFront::CachePolicy') =>
    ({ Resources: Object.fromEntries(names.map((name) => [name, { Type: type }])) }) as never;
  const policies = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => `${prefix}${index}`);

  test('warns before an update that needs the old and the new policies of a large stack at once', () => {
    const [warning, ...others] = cloudfrontPolicyLimitWarnings({
      template: templateWith(policies(11, 'New')),
      deployedTemplate: templateWith(policies(11, 'Old'))
    });
    expect(others).toEqual([]);
    expect(warning).toContain(
      'needs up to 22 custom CloudFront cache policies at the same time, and 11 when it is done'
    );
    expect(warning).toContain('ask AWS for a higher CloudFront limit in Service Quotas');
    expect(
      cloudfrontPolicyLimitWarnings({
        template: templateWith(policies(11, 'New'), 'AWS::CloudFront::OriginRequestPolicy'),
        deployedTemplate: undefined
      })
    ).toEqual([expect.stringContaining('needs up to 11 custom CloudFront origin request policies at the same time.')]);
  });

  test('is shown with the template a deploy previews for the confirmation, and not again after the build', async () => {
    const routeRewrites = policies(11, 'path').map((path, index) => ({
      path: `/${path}`,
      cachingOptions: { defaultTTL: index + 1 }
    }));
    const warn = spyOn(tuiManager, 'warn').mockImplementation(() => {});
    const limitWarnings = () => warn.mock.calls.filter(([message]) => message.includes('CloudFront cache policies'));
    try {
      await synthesizeFixture({
        compiledConfig: {
          config: {
            resources: { api: { type: 'http-api-gateway', properties: { cdn: { enabled: true, routeRewrites } } } }
          },
          transforms: {}
        } as never,
        workingDir: join(import.meta.dir, 'fixtures'),
        beforeFinalize: () => {
          calculatedStackOverviewManager.isPreviewingTemplate = true;
        }
      });
      expect(limitWarnings()).toHaveLength(1);
      templateManager.warnOnce(limitWarnings()[0][0]);
      expect(limitWarnings()).toHaveLength(1);
    } finally {
      calculatedStackOverviewManager.isPreviewingTemplate = false;
      warn.mockRestore();
    }
  });

  test('counts what the update needs at once, not the size of the stack before or after it', () => {
    expect(
      cloudfrontPolicyLimitWarnings({
        template: templateWith(policies(6, 'New')),
        deployedTemplate: templateWith(policies(6, 'Old'))
      })
    ).toEqual([
      expect.stringContaining('needs up to 12 custom CloudFront cache policies at the same time, and 6 when')
    ]);
  });

  test('says nothing about a small stack, or a deployment that adds no policy', () => {
    const large = templateWith(policies(15, 'Same'));
    expect(cloudfrontPolicyLimitWarnings({ template: large, deployedTemplate: large })).toEqual([]);
    expect(
      cloudfrontPolicyLimitWarnings({
        template: templateWith(policies(5, 'New')),
        deployedTemplate: templateWith(policies(5, 'Old'))
      })
    ).toEqual([]);
  });
});
