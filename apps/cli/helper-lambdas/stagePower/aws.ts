import {
  type ApplicationAutoScalingClient,
  DescribeScalableTargetsCommand,
  RegisterScalableTargetCommand
} from '@aws-sdk/client-application-auto-scaling';
import {
  type AutoScalingClient,
  DescribeAutoScalingGroupsCommand,
  UpdateAutoScalingGroupCommand
} from '@aws-sdk/client-auto-scaling';
import { type ApiGatewayV2Client, GetRouteCommand, UpdateRouteCommand } from '@aws-sdk/client-apigatewayv2';
import { type CloudFormationClient, ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import { type CloudWatchClient, PutMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import {
  type ECSClient,
  DescribeServicesCommand,
  DescribeTasksCommand,
  ListTasksCommand,
  UpdateServiceCommand
} from '@aws-sdk/client-ecs';
import {
  type ElasticLoadBalancingV2Client,
  DescribeRulesCommand,
  DescribeTargetHealthCommand,
  ModifyRuleCommand
} from '@aws-sdk/client-elastic-load-balancing-v2';
import {
  type RDSClient,
  DescribeDBClustersCommand,
  DescribeDBInstancesCommand,
  StartDBClusterCommand,
  StartDBInstanceCommand,
  StopDBClusterCommand,
  StopDBInstanceCommand
} from '@aws-sdk/client-rds';
import { type SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { POWER_METRIC_NAMESPACE } from './contract';

/**
 * The AWS calls a sleep and a wake make, behind an interface small enough to fake in tests. The workflow uses it with
 * its own role, the CLI with the user's credentials. Reads return `undefined` for a resource that does not exist.
 *
 * A call that changes a resource takes the signal of whoever allows the change (in the workflow the run-time writer's
 * `mutate`), sends one request, and returns the client's answer as it is: the writer reads from it how often the
 * client tried.
 */

export type ScalingSuspension = { dynamicScalingIn: boolean; dynamicScalingOut: boolean; scheduledScaling: boolean };

export type LiveService = {
  desiredCount: number;
  runningCount: number;
  pendingCount: number;
  /** Fargate with rolling updates: the only kind a sleep stops. */
  stoppable: boolean;
  /** One deployment, with as many tasks running as wanted. */
  steady: boolean;
  targetGroupArns: string[];
  /** The service runs on Fargate Spot, and AWS said lately that it had no capacity: the time it said so last. */
  spotCapacityShortAt?: string;
};

/**
 * A load balancer rule as a sleep may swap it: one forward action, to its target groups with their weights. `other`
 * for any other rule, which a sleep leaves alone.
 */
export type RuleForward = { groups: { targetGroupArn: string; weight: number }[]; order?: number };
export type LiveRuleForward = RuleForward | 'other';

export type LiveDatabase = {
  /** AWS's status word: `available`, `stopping`, `stopped`, `starting`, `backing-up`, ... */
  status: string;
  /** Why AWS does not allow this database to be stopped, in plain words. Absent when it can be. */
  cannotStop?: string;
};

export type LiveGroup = {
  minSize: number;
  desiredCapacity: number;
  /** Instances that exist, whatever their state. */
  instances: number;
  inService: number;
  /** The IDs of the instances that are in service. */
  inServiceIds: string[];
};

/** What a NAT instance writes to its heartbeat parameter while it forwards traffic. */
export type NatHeartbeat = { instanceId: string; atMs: number };

export type StackResource = { logicalId: string; physicalId: string; type: string };

export type PowerAws = {
  listStackResources: () => Promise<StackResource[]>;
  describeService: (cluster: string, service: string) => Promise<LiveService | undefined>;
  setServiceDesiredCount: (
    cluster: string,
    service: string,
    desiredCount: number,
    signal: AbortSignal
  ) => Promise<unknown>;
  /**
   * How many tasks of the service may still run containers: every task that has not reached `DEPROVISIONING` or
   * `STOPPED`. Unlike `runningCount`, it includes tasks that are stopping.
   */
  countUnstoppedTasks: (cluster: string, service: string) => Promise<number>;
  describeScaling: (resourceId: string) => Promise<ScalingSuspension | undefined>;
  setScalingSuspended: (resourceId: string, suspended: ScalingSuspension, signal: AbortSignal) => Promise<unknown>;
  /** How many registered targets of the groups are not healthy yet. */
  countUnhealthyTargets: (targetGroupArns: string[]) => Promise<number>;
  describeCluster: (clusterId: string) => Promise<LiveDatabase | undefined>;
  stopCluster: (clusterId: string, signal: AbortSignal) => Promise<unknown>;
  startCluster: (clusterId: string, signal: AbortSignal) => Promise<unknown>;
  describeInstance: (instanceId: string) => Promise<LiveDatabase | undefined>;
  stopInstance: (instanceId: string, signal: AbortSignal) => Promise<unknown>;
  startInstance: (instanceId: string, signal: AbortSignal) => Promise<unknown>;
  describeGroup: (groupName: string) => Promise<LiveGroup | undefined>;
  setGroupSize: (
    groupName: string,
    size: { minSize: number; desiredCapacity: number },
    signal: AbortSignal
  ) => Promise<unknown>;
  putMetric: (metric: { name: string; value: number; at: Date }) => Promise<void>;
  /** The last heartbeat of a NAT instance, or `undefined` when there is none yet or it cannot be read. */
  readNatHeartbeat: (parameterName: string) => Promise<NatHeartbeat | undefined>;
  /** `integrations/<id>`, the route's target. */
  getRouteTarget: (apiId: string, routeId: string) => Promise<string | undefined>;
  setRouteTarget: (apiId: string, routeId: string, target: string, signal: AbortSignal) => Promise<unknown>;
  getRuleForward: (ruleArn: string) => Promise<LiveRuleForward | undefined>;
  setRuleForward: (ruleArn: string, forward: RuleForward, signal: AbortSignal) => Promise<unknown>;
};

export type PowerAwsClients = {
  apiGateway: ApiGatewayV2Client;
  cloudFormation: CloudFormationClient;
  ecs: ECSClient;
  scaling: ApplicationAutoScalingClient;
  rds: RDSClient;
  autoScaling: AutoScalingClient;
  loadBalancing: ElasticLoadBalancingV2Client;
  cloudWatch: CloudWatchClient;
  ssm: SSMClient;
};

const ECS_SCALABLE_DIMENSION = 'ecs:service:DesiredCount';
/** A task's `lastStatus` once its containers have stopped. `DEPROVISIONING` only detaches its network interface. */
const CONTAINERS_STOPPED = new Set(['DEPROVISIONING', 'STOPPED']);

const isNotFound = (error: unknown) =>
  /NotFound|DBInstanceNotFound|DBClusterNotFoundFault|RuleNotFound/.test((error as { name?: string }).name ?? '');

/** What ECS says in a service's events when Fargate Spot has no capacity for a task. */
const SPOT_CAPACITY_SHORT = /capacity is unavailable/i;
/** Events older than this say nothing about the wake at hand. */
const SPOT_EVENT_WINDOW_MS = 60 * 60_000;

/** `service/<cluster>/<service>`: how Application Auto Scaling names an ECS service. */
export const scalingResourceId = (cluster: string, serviceArn: string) =>
  `service/${cluster}/${serviceArn.slice(serviceArn.lastIndexOf('/') + 1)}`;

/** The cluster's name from a service ARN of the form `arn:aws:ecs:<region>:<account>:service/<cluster>/<service>`. */
export const clusterOfServiceArn = (serviceArn: string): string | undefined => {
  const [, cluster, service] = serviceArn.slice(serviceArn.indexOf(':service/') + 1).split('/');
  return cluster && service ? cluster : undefined;
};

/** The clients that send the calls that change a resource. */
export type PowerChangeClients = Pick<
  PowerAwsClients,
  'ecs' | 'scaling' | 'rds' | 'autoScaling' | 'apiGateway' | 'loadBalancing'
>;

export const createPowerAws = ({
  clients: { apiGateway, cloudFormation, ecs, scaling, rds, autoScaling, loadBalancing, cloudWatch, ssm },
  changeClients = { ecs, scaling, rds, autoScaling, apiGateway, loadBalancing },
  stackId,
  stackName,
  signal
}: {
  clients: PowerAwsClients;
  /**
   * For the calls that change a resource. The workflow passes clients that send one request and never retry: an answer
   * to a retry does not say what became of the attempt before it.
   */
  changeClients?: PowerChangeClients;
  /** The stack's CloudFormation ID or name. */
  stackId: string;
  stackName: string;
  /** Aborts every call: the caller's time is up. */
  signal?: AbortSignal;
}): PowerAws => {
  const options = signal ? { abortSignal: signal } : {};
  const changing = (allowed: AbortSignal) => ({ abortSignal: signal ? AbortSignal.any([signal, allowed]) : allowed });
  return {
    listStackResources: async () => {
      const resources: StackResource[] = [];
      let NextToken: string | undefined;
      do {
        const page = await cloudFormation.send(
          new ListStackResourcesCommand({ StackName: stackId, NextToken }),
          options
        );
        for (const { LogicalResourceId, PhysicalResourceId, ResourceType } of page.StackResourceSummaries ?? []) {
          if (LogicalResourceId && PhysicalResourceId && ResourceType) {
            resources.push({ logicalId: LogicalResourceId, physicalId: PhysicalResourceId, type: ResourceType });
          }
        }
        NextToken = page.NextToken;
      } while (NextToken);
      return resources;
    },

    describeService: async (cluster, service) => {
      const { services = [] } = await ecs.send(new DescribeServicesCommand({ cluster, services: [service] }), options);
      const [found] = services;
      if (!found || found.status === 'INACTIVE') return undefined;
      const { desiredCount = 0, runningCount = 0, pendingCount = 0, deployments = [], loadBalancers = [] } = found;
      const fargate =
        found.launchType === 'FARGATE' ||
        (found.capacityProviderStrategy ?? []).some(({ capacityProvider }) => capacityProvider?.startsWith('FARGATE'));
      const spot = (found.capacityProviderStrategy ?? []).some(
        ({ capacityProvider }) => capacityProvider === 'FARGATE_SPOT'
      );
      // Newest first. Only the time is kept: an event's message names the service, nothing more.
      const shortAt = spot
        ? (found.events ?? []).find(
            ({ message, createdAt }) =>
              SPOT_CAPACITY_SHORT.test(message ?? '') &&
              createdAt &&
              Date.now() - createdAt.getTime() < SPOT_EVENT_WINDOW_MS
          )?.createdAt
        : undefined;
      return {
        desiredCount,
        runningCount,
        pendingCount,
        stoppable:
          fargate && (found.deploymentController?.type ?? 'ECS') === 'ECS' && found.schedulingStrategy !== 'DAEMON',
        steady: deployments.length <= 1 && runningCount === desiredCount && pendingCount === 0,
        targetGroupArns: loadBalancers.flatMap(({ targetGroupArn }) => (targetGroupArn ? [targetGroupArn] : [])),
        ...(shortAt && { spotCapacityShortAt: shortAt.toISOString() })
      };
    },
    setServiceDesiredCount: (cluster, service, desiredCount, allowed) =>
      changeClients.ecs.send(new UpdateServiceCommand({ cluster, service, desiredCount }), changing(allowed)),
    countUnstoppedTasks: async (cluster, service) => {
      const serviceName = service.slice(service.lastIndexOf('/') + 1);
      const taskArns: string[] = [];
      // A task that is stopping has the desired status `STOPPED`, so both lists are needed.
      for (const desiredStatus of ['RUNNING', 'STOPPED'] as const) {
        let nextToken: string | undefined;
        do {
          const page = await ecs.send(
            new ListTasksCommand({ cluster, serviceName, desiredStatus, nextToken }),
            options
          );
          taskArns.push(...(page.taskArns ?? []));
          nextToken = page.nextToken;
        } while (nextToken);
      }
      let count = 0;
      for (let index = 0; index < taskArns.length; index += 100) {
        const { tasks = [] } = await ecs.send(
          new DescribeTasksCommand({ cluster, tasks: taskArns.slice(index, index + 100) }),
          options
        );
        count += tasks.filter(({ lastStatus }) => !CONTAINERS_STOPPED.has(lastStatus ?? '')).length;
      }
      return count;
    },

    describeScaling: async (resourceId) => {
      const { ScalableTargets = [] } = await scaling.send(
        new DescribeScalableTargetsCommand({
          ServiceNamespace: 'ecs',
          ResourceIds: [resourceId],
          ScalableDimension: ECS_SCALABLE_DIMENSION
        }),
        options
      );
      const [target] = ScalableTargets;
      if (!target) return undefined;
      return {
        dynamicScalingIn: target.SuspendedState?.DynamicScalingInSuspended ?? false,
        dynamicScalingOut: target.SuspendedState?.DynamicScalingOutSuspended ?? false,
        scheduledScaling: target.SuspendedState?.ScheduledScalingSuspended ?? false
      };
    },
    setScalingSuspended: (resourceId, suspended, allowed) =>
      // Only the three flags: the capacity bounds are left out, so they stay what the deploy set.
      changeClients.scaling.send(
        new RegisterScalableTargetCommand({
          ServiceNamespace: 'ecs',
          ResourceId: resourceId,
          ScalableDimension: ECS_SCALABLE_DIMENSION,
          SuspendedState: {
            DynamicScalingInSuspended: suspended.dynamicScalingIn,
            DynamicScalingOutSuspended: suspended.dynamicScalingOut,
            ScheduledScalingSuspended: suspended.scheduledScaling
          }
        }),
        changing(allowed)
      ),

    countUnhealthyTargets: async (targetGroupArns) => {
      let unhealthy = 0;
      for (const TargetGroupArn of targetGroupArns) {
        const { TargetHealthDescriptions = [] } = await loadBalancing.send(
          new DescribeTargetHealthCommand({ TargetGroupArn }),
          options
        );
        // A target that is draining belongs to a task that is going away, not to one that is starting.
        const counted = TargetHealthDescriptions.filter(({ TargetHealth }) => TargetHealth?.State !== 'draining');
        const healthy = counted.filter(({ TargetHealth }) => TargetHealth?.State === 'healthy').length;
        // No target registered yet counts as not healthy: the service's tasks are still on their way.
        unhealthy += counted.length ? counted.length - healthy : 1;
      }
      return unhealthy;
    },

    describeCluster: async (clusterId) => {
      try {
        const { DBClusters = [] } = await rds.send(
          new DescribeDBClustersCommand({ DBClusterIdentifier: clusterId }),
          options
        );
        const [cluster] = DBClusters;
        if (!cluster) return undefined;
        const cannotStop = cluster.ReplicationSourceIdentifier
          ? 'it replicates from another database'
          : cluster.ReadReplicaIdentifiers?.length
            ? 'another database replicates from it'
            : cluster.EngineMode && cluster.EngineMode !== 'provisioned'
              ? `AWS cannot stop a cluster in ${cluster.EngineMode} mode`
              : undefined;
        return { status: cluster.Status ?? 'unknown', ...(cannotStop && { cannotStop }) };
      } catch (error) {
        if (isNotFound(error)) return undefined;
        throw error;
      }
    },
    stopCluster: (clusterId, allowed) =>
      changeClients.rds.send(new StopDBClusterCommand({ DBClusterIdentifier: clusterId }), changing(allowed)),
    startCluster: (clusterId, allowed) =>
      changeClients.rds.send(new StartDBClusterCommand({ DBClusterIdentifier: clusterId }), changing(allowed)),

    describeInstance: async (instanceId) => {
      try {
        const { DBInstances = [] } = await rds.send(
          new DescribeDBInstancesCommand({ DBInstanceIdentifier: instanceId }),
          options
        );
        const [instance] = DBInstances;
        if (!instance) return undefined;
        const cannotStop = instance.ReadReplicaSourceDBInstanceIdentifier
          ? 'it is a read replica'
          : instance.ReadReplicaDBInstanceIdentifiers?.length || instance.ReadReplicaDBClusterIdentifiers?.length
            ? 'it has read replicas'
            : instance.DBClusterIdentifier
              ? 'it belongs to a database cluster'
              : instance.MultiAZ && instance.Engine?.startsWith('sqlserver')
                ? 'AWS cannot stop SQL Server with a standby in a second zone'
                : undefined;
        return { status: instance.DBInstanceStatus ?? 'unknown', ...(cannotStop && { cannotStop }) };
      } catch (error) {
        if (isNotFound(error)) return undefined;
        throw error;
      }
    },
    stopInstance: (instanceId, allowed) =>
      changeClients.rds.send(new StopDBInstanceCommand({ DBInstanceIdentifier: instanceId }), changing(allowed)),
    startInstance: (instanceId, allowed) =>
      changeClients.rds.send(new StartDBInstanceCommand({ DBInstanceIdentifier: instanceId }), changing(allowed)),

    describeGroup: async (groupName) => {
      const { AutoScalingGroups = [] } = await autoScaling.send(
        new DescribeAutoScalingGroupsCommand({ AutoScalingGroupNames: [groupName] }),
        options
      );
      const [group] = AutoScalingGroups;
      if (!group) return undefined;
      const instances = group.Instances ?? [];
      const inServiceIds = instances.flatMap(({ LifecycleState, InstanceId }) =>
        LifecycleState === 'InService' && InstanceId ? [InstanceId] : []
      );
      return {
        minSize: group.MinSize ?? 0,
        desiredCapacity: group.DesiredCapacity ?? 0,
        instances: instances.length,
        inService: inServiceIds.length,
        inServiceIds
      };
    },
    setGroupSize: (groupName, { minSize, desiredCapacity }, allowed) =>
      changeClients.autoScaling.send(
        new UpdateAutoScalingGroupCommand({
          AutoScalingGroupName: groupName,
          MinSize: minSize,
          DesiredCapacity: desiredCapacity
        }),
        changing(allowed)
      ),

    getRouteTarget: async (apiId, routeId) => {
      try {
        const { Target } = await apiGateway.send(new GetRouteCommand({ ApiId: apiId, RouteId: routeId }), options);
        return Target;
      } catch (error) {
        if (isNotFound(error)) return undefined;
        throw error;
      }
    },
    // Only the target. The route's authorization (an authorizer, IAM, JWT) stays as the deploy set it.
    setRouteTarget: (apiId, routeId, target, allowed) =>
      changeClients.apiGateway.send(
        new UpdateRouteCommand({ ApiId: apiId, RouteId: routeId, Target: target }),
        changing(allowed)
      ),

    getRuleForward: async (ruleArn) => {
      try {
        const { Rules = [] } = await loadBalancing.send(new DescribeRulesCommand({ RuleArns: [ruleArn] }), options);
        const actions = Rules[0]?.Actions;
        if (!actions) return undefined;
        const [action] = actions;
        if (actions.length !== 1 || action?.Type !== 'forward') return 'other';
        const weighted = action.ForwardConfig?.TargetGroups ?? [];
        const groups = weighted.length
          ? weighted.map(({ TargetGroupArn, Weight }) => ({
              targetGroupArn: TargetGroupArn ?? '',
              weight: Weight ?? 1
            }))
          : action.TargetGroupArn
            ? [{ targetGroupArn: action.TargetGroupArn, weight: 1 }]
            : [];
        if (!groups.length || groups.some(({ targetGroupArn }) => !targetGroupArn)) return 'other';
        return { groups, ...(action.Order !== undefined && { order: action.Order }) };
      } catch (error) {
        if (isNotFound(error)) return undefined;
        throw error;
      }
    },
    // The rule's conditions and priority stay; only its one forward action changes. One target group is written as
    // the template writes it; several with their weights.
    setRuleForward: (ruleArn, { groups, order }, allowed) =>
      changeClients.loadBalancing.send(
        new ModifyRuleCommand({
          RuleArn: ruleArn,
          Actions: [
            {
              Type: 'forward',
              ...(groups.length === 1
                ? { TargetGroupArn: groups[0]!.targetGroupArn }
                : {
                    ForwardConfig: {
                      TargetGroups: groups.map(({ targetGroupArn, weight }) => ({
                        TargetGroupArn: targetGroupArn,
                        Weight: weight
                      }))
                    }
                  }),
              ...(order !== undefined && { Order: order })
            }
          ]
        }),
        changing(allowed)
      ),

    putMetric: async ({ name, value, at }) => {
      await cloudWatch.send(
        new PutMetricDataCommand({
          Namespace: POWER_METRIC_NAMESPACE,
          MetricData: [
            {
              MetricName: name,
              // One dimension only: every further value would be another billed series.
              Dimensions: [{ Name: 'Stack', Value: stackName }],
              Value: value,
              Unit: 'Seconds',
              Timestamp: at
            }
          ]
        }),
        options
      );
    },

    readNatHeartbeat: async (parameterName) => {
      try {
        const { Parameter } = await ssm.send(new GetParameterCommand({ Name: parameterName }), options);
        const { instanceId, at } = JSON.parse(Parameter?.Value ?? '{}') as { instanceId?: unknown; at?: unknown };
        return typeof instanceId === 'string' && typeof at === 'number' ? { instanceId, atMs: at * 1000 } : undefined;
      } catch (error) {
        // The parameter exists from the deploy on, with a placeholder until the first instance writes it.
        if ((error as { name?: string }).name === 'ParameterNotFound' || error instanceof SyntaxError) return undefined;
        throw error;
      }
    }
  };
};
