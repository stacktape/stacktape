import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import type { StpHelperLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import { resolveVisitEntries, STAGE_WAKER_RESOURCE_NAME } from '@domain-services/stacktape-features/stage-power-idle';
import {
  getStageWakerStatements,
  wakerSettingsOf,
  wakerTargetGroupName
} from '@domain-services/stacktape-features/stage-waker';
import { templateManager } from '@domain-services/template-manager';
import { STAGE_WAKER_RESERVED_CONCURRENCY, type StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import { getAtt, ref } from '@stacktape/cloudformation/intrinsics';
import { cfnResource } from '@stacktape/cloudformation/resource';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { getHttpApiLambdaPermission } from '../_utils/http-api-events';
import { resolveFunction } from '../functions';

/**
 * `sleep.whenIdle`: the waker and what a sleep swaps a route to. Nothing here changes a route or a rule of the
 * template: the integrations and target groups wait, unused, until a sleep points a route at them (`transition.ts`).
 * A stack without `whenIdle` gets nothing from here.
 */

type FeatureContextForWaker = Parameters<typeof getStageWakerStatements>[0];

const wakerArn = (waker: StpHelperLambdaFunction) => getAtt(waker.cfLogicalName, 'Arn');

/**
 * A 503 from the waker must not be cached by a CDN in front. CloudFront keeps an error for 10 seconds unless told
 * otherwise; these distributions are told to keep a 503 for 0 seconds. Only the distributions in front of an HTTP API
 * or a load balancer whose routes a sleep swaps.
 */
const doNotCache503 = (template: CloudFormationTemplate, distributionLogicalIds: string[]) => {
  for (const logicalId of distributionLogicalIds) {
    const distribution = template.Resources?.[logicalId] as
      | { Properties?: { DistributionConfig?: { CustomErrorResponses?: Record<string, unknown>[] } } }
      | undefined;
    const config = distribution?.Properties?.DistributionConfig;
    if (!config) continue;
    const responses = config.CustomErrorResponses ?? [];
    if (responses.some(({ ErrorCode }) => ErrorCode === 503)) continue;
    config.CustomErrorResponses = [...responses, { ErrorCode: 503, ErrorCachingMinTTL: 0 }];
  }
};

/** The CloudFront distributions whose origin is one of these HTTP APIs or load balancers. */
const distributionsInFront = ({ httpApis, loadBalancers }: { httpApis: string[]; loadBalancers: string[] }) => {
  const associations = configManager.allCdnAssociations;
  return [
    ...httpApis.flatMap((name) => associations['http-api-gateway'][name] ?? []),
    ...loadBalancers.flatMap((name) => associations['application-load-balancer'][name] ?? [])
  ].map(({ cdnAttachedResource }) => cfLogicalNames.cloudfrontDistribution(cdnAttachedResource.name, 0));
};

/** Lambda keeps this much of an account's concurrency unreserved and refuses a reservation that would leave less. */
const MIN_UNRESERVED_CONCURRENCY = 100;

/**
 * Whether the account can reserve the waker's concurrency, so that a flood of requests to a sleeping stage cannot take
 * concurrency from the account's other functions. A new account often has a quota of 10 and can reserve nothing: there
 * the waker shares the account's concurrency like any function, and the deploy still works. `false` when the account's
 * settings cannot be read.
 */
const accountCanReserve = async () => {
  const concurrency = await awsSdkManager.lambda.getAccountConcurrency().catch(() => undefined);
  return Boolean(
    concurrency && concurrency.unreserved - STAGE_WAKER_RESERVED_CONCURRENCY >= MIN_UNRESERVED_CONCURRENCY
  );
};

export const resolveStageWaker = ({
  context,
  workflows
}: {
  context: FeatureContextForWaker;
  workflows: StpHelperLambdaFunction[];
}) => {
  const waker = configManager.stageWakerFunction;
  const power = wakerSettingsOf(configManager.stacktapeFeatures) as StagePowerSettings | undefined;
  const workflow = workflows.find(({ stacktapeFeature }) => stacktapeFeature === 'stage-power');
  if (!waker || !power || !workflow) return;

  resolveFunction({
    lambdaProps: { ...waker, iamRoleStatements: getStageWakerStatements(context, workflow) }
  });

  const { swaps } = resolveVisitEntries(configManager, power.targets);
  const httpApis = [...new Set(swaps.flatMap(({ httpApiName }) => (httpApiName ? [httpApiName] : [])))];
  const loadBalancers = [
    ...new Set(swaps.flatMap(({ loadBalancerName }) => (loadBalancerName ? [loadBalancerName] : [])))
  ];
  const { nameChain } = waker;

  for (const httpApiName of httpApis) {
    calculatedStackOverviewManager.addCfChildResource({
      nameChain,
      cfLogicalName: cfLogicalNames.httpApiLambdaIntegration({
        stpResourceName: STAGE_WAKER_RESOURCE_NAME,
        stpHttpApiGatewayName: httpApiName
      }),
      resource: cfnResource('AWS::ApiGatewayV2::Integration', {
        ApiId: ref(cfLogicalNames.httpApi(httpApiName)),
        IntegrationType: 'AWS_PROXY',
        IntegrationUri: wakerArn(waker),
        PayloadFormatVersion: '2.0'
      })
    });
    calculatedStackOverviewManager.addCfChildResource({
      nameChain,
      cfLogicalName: cfLogicalNames.httpApiLambdaPermission({
        stpResourceNameOfLambda: STAGE_WAKER_RESOURCE_NAME,
        stpResourceNameOfHttpApiGateway: httpApiName
      }),
      resource: getHttpApiLambdaPermission({ lambdaEndpointArn: wakerArn(waker), stpResourceName: httpApiName })
    });
  }

  const { stackName, region, accountId } = calculatedStackOverviewManager.context;
  for (const loadBalancerName of loadBalancers) {
    const targetGroupName = wakerTargetGroupName(stackName, loadBalancerName);
    const permissionLogicalId = cfLogicalNames.lambdaTargetGroupPermission(STAGE_WAKER_RESOURCE_NAME, loadBalancerName);
    calculatedStackOverviewManager.addCfChildResource({
      nameChain,
      cfLogicalName: permissionLogicalId,
      resource: cfnResource('AWS::Lambda::Permission', {
        FunctionName: wakerArn(waker),
        Action: 'lambda:InvokeFunction',
        Principal: 'elasticloadbalancing.amazonaws.com',
        // The target group's ID is not known before it exists, and it must exist with the waker registered in it.
        SourceArn: `arn:aws:elasticloadbalancing:${region}:${accountId}:targetgroup/${targetGroupName}/*`
      })
    });
    const targetGroup = cfnResource('AWS::ElasticLoadBalancingV2::TargetGroup', {
      TargetType: 'lambda',
      Targets: [{ Id: wakerArn(waker) }],
      Name: targetGroupName
    });
    targetGroup.DependsOn = [permissionLogicalId];
    calculatedStackOverviewManager.addCfChildResource({
      nameChain,
      cfLogicalName: cfLogicalNames.targetGroup({ stpResourceName: STAGE_WAKER_RESOURCE_NAME, loadBalancerName }),
      resource: targetGroup
    });
  }

  const distributions = distributionsInFront({ httpApis, loadBalancers });
  templateManager.addFinalTemplateOverrideFn(async (template) => {
    // What the settings name must be in the template: a sleep swaps between these.
    const missing = power
      .whenIdle!.swaps.flatMap((swap) =>
        swap.kind === 'http-api-route'
          ? [swap.apiLogicalId, swap.routeLogicalId, swap.integrationLogicalId, swap.wakerIntegrationLogicalId]
          : [swap.ruleLogicalId, swap.targetGroupLogicalId, swap.wakerTargetGroupLogicalId]
      )
      .find((logicalId) => !template.Resources?.[logicalId]);
    if (missing) {
      throw new Error(`sleep.whenIdle names ${missing}, which is not a resource of this stack's template.`);
    }
    doNotCache503(template, distributions);
    if (await accountCanReserve()) {
      const wakerResource = template.Resources?.[waker.cfLogicalName] as
        | { Properties?: Record<string, unknown> }
        | undefined;
      if (wakerResource?.Properties) {
        wakerResource.Properties.ReservedConcurrentExecutions = STAGE_WAKER_RESERVED_CONCURRENCY;
      }
    }
    // A sleeping route or rule leads to the waker's integration or target group, which the template does not show.
    // CloudFormation must delete the route or rule first, or deleting a sleeping stage fails with "in use".
    for (const swap of power.whenIdle!.swaps) {
      const [logicalId, wakerLogicalId] =
        swap.kind === 'http-api-route'
          ? [swap.routeLogicalId, swap.wakerIntegrationLogicalId]
          : [swap.ruleLogicalId, swap.wakerTargetGroupLogicalId];
      const resource = template.Resources![logicalId] as { DependsOn?: string | string[] };
      const dependsOn = [resource.DependsOn ?? []].flat();
      if (!dependsOn.includes(wakerLogicalId)) resource.DependsOn = [...dependsOn, wakerLogicalId];
    }
  });
};
