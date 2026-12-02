import type {
  LiveDatabase,
  LiveGroup,
  NatHeartbeat,
  PowerAws,
  RuleForward,
  ScalingSuspension,
  StackResource
} from './aws';
import type { StagePowerSettings, WhenIdleSettings } from './contract';

/**
 * A stage's AWS resources in memory, for tests of sleep and wake: an API with two services (one scaled), an Aurora
 * cluster, an RDS instance, a NAT instance group and a bastion. `settle()` lets time pass on the AWS side: tasks
 * stop and start, databases finish stopping and starting, instances come and go.
 */

type FakeService = {
  desired: number;
  running: number;
  stoppable: boolean;
  targetGroupArns: string[];
  unhealthy: number;
  /** AWS said at this time that Fargate Spot had no capacity for a task of the service. */
  spotShortAt?: string;
  /** Tasks that left `running` but whose containers still run. `settle()` leaves them; a test ends them. */
  stopping?: number;
};

export const SERVICE_ARN = (name: string) =>
  `arn:aws:ecs:eu-west-1:111111111111:service/shop-staging-${name}/${name}-svc`;

/** The heartbeat parameter of the fake NAT instance group. */
export const NAT_HEARTBEAT_PARAMETER = '/stp/shop-staging/nat-0';

/**
 * `clock` is the time a NAT instance writes into its heartbeat once it forwards traffic. A NAT group in `natSilent`
 * gets instances in service that never write one.
 */
export const createFakeStage = ({ clock = () => Date.now() }: { clock?: () => number } = {}) => {
  const services = new Map<string, FakeService>([
    [SERVICE_ARN('api'), { desired: 2, running: 2, stoppable: true, targetGroupArns: ['tg-api'], unhealthy: 0 }],
    [SERVICE_ARN('worker'), { desired: 1, running: 1, stoppable: true, targetGroupArns: [], unhealthy: 0 }]
  ]);
  const scaling = new Map<string, ScalingSuspension>([
    [
      'service/shop-staging-api/api-svc',
      // Scale-in was already suspended by the team before any sleep.
      { dynamicScalingIn: true, dynamicScalingOut: false, scheduledScaling: false }
    ]
  ]);
  const clusters = new Map<string, LiveDatabase>([['shop-staging-auroradb', { status: 'available' }]]);
  const instances = new Map<string, LiveDatabase>([['shop-staging-maindb', { status: 'available' }]]);
  const groups = new Map<string, LiveGroup>([
    ['shop-staging-nat-0', { minSize: 1, desiredCapacity: 1, instances: 1, inService: 1, inServiceIds: ['i-nat-1'] }],
    [
      'shop-staging-bastion',
      { minSize: 1, desiredCapacity: 1, instances: 1, inService: 1, inServiceIds: ['i-bastion-1'] }
    ]
  ]);
  const resources: StackResource[] = [
    { logicalId: 'ApiEcsService', physicalId: SERVICE_ARN('api'), type: 'AWS::ECS::Service' },
    { logicalId: 'WorkerEcsService', physicalId: SERVICE_ARN('worker'), type: 'AWS::ECS::Service' },
    { logicalId: 'AuroraDbCluster', physicalId: 'shop-staging-auroradb', type: 'AWS::RDS::DBCluster' },
    { logicalId: 'MainDbInstance', physicalId: 'shop-staging-maindb', type: 'AWS::RDS::DBInstance' },
    { logicalId: 'NatAsg0', physicalId: 'shop-staging-nat-0', type: 'AWS::AutoScaling::AutoScalingGroup' },
    { logicalId: 'BastionAsg', physicalId: 'shop-staging-bastion', type: 'AWS::AutoScaling::AutoScalingGroup' },
    // `whenIdle`: the API's HTTP API route and its load balancer rule, and the waker's counterparts.
    { logicalId: 'ApiHttpApi', physicalId: 'api123', type: 'AWS::ApiGatewayV2::Api' },
    { logicalId: 'ApiRoute', physicalId: 'route-api', type: 'AWS::ApiGatewayV2::Route' },
    { logicalId: 'ApiIntegration', physicalId: 'int-api', type: 'AWS::ApiGatewayV2::Integration' },
    { logicalId: 'WakerIntegration', physicalId: 'int-waker', type: 'AWS::ApiGatewayV2::Integration' },
    { logicalId: 'ApiRule', physicalId: 'rule-api', type: 'AWS::ElasticLoadBalancingV2::ListenerRule' },
    { logicalId: 'ApiTargetGroup', physicalId: 'tg-api', type: 'AWS::ElasticLoadBalancingV2::TargetGroup' },
    { logicalId: 'WakerTargetGroup', physicalId: 'tg-waker', type: 'AWS::ElasticLoadBalancingV2::TargetGroup' }
  ];
  const routes = new Map<string, string>([['route-api', 'integrations/int-api']]);
  const rules = new Map<string, RuleForward | 'other'>([
    ['rule-api', { groups: [{ targetGroupArn: 'tg-api', weight: 1 }], order: 1 }]
  ]);
  /** Every call that changed something, in order. */
  const changes: string[] = [];
  const metrics: { name: string; value: number }[] = [];
  /** An answer of AWS that says the call was not applied: its error's name with a status of the 4xx kind. */
  const refusal = (name: string) =>
    Object.assign(new Error('refused'), { name, $metadata: { httpStatusCode: 400, attempts: 1 } });
  /** Calls that AWS refuses, by the name they appear with in `changes`. */
  const refuse = new Map<string, string>();
  const heartbeats = new Map<string, NatHeartbeat>([
    [NAT_HEARTBEAT_PARAMETER, { instanceId: 'i-nat-1', atMs: clock() }]
  ]);
  const natSilent = new Set<string>();
  /**
   * The capacity bounds of a scaling target. Registering the target, also only to change its flags, moves the
   * service's task count into them (`RegisterScalableTarget`).
   */
  const scalingBounds = new Map<string, { min: number; max: number }>();
  let launched = 1;
  /**
   * Calls that get no answer, by the same name: the connection is lost. `applied` says whether AWS applied the call
   * all the same.
   */
  const noAnswer = new Map<string, 'applied' | 'dropped'>();
  const changing = async (call: string, apply: () => void) => {
    const error = refuse.get(call);
    if (error) throw refusal(error);
    const lost = noAnswer.get(call);
    if (lost !== 'dropped') {
      changes.push(call);
      apply();
    }
    if (lost) throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError', code: 'ECONNRESET' });
  };
  const startStop = (
    databases: Map<string, LiveDatabase>,
    id: string,
    { from, to }: { from: string; to: string },
    call: string
  ) =>
    changing(`${call} ${id}`, () => {
      const database = databases.get(id)!;
      if (database.status !== from) throw refusal('InvalidDBInstanceStateFault');
      database.status = to;
    });

  const aws: PowerAws = {
    listStackResources: async () => resources,
    describeService: async (_cluster, arn) => {
      const service = services.get(arn);
      return (
        service && {
          desiredCount: service.desired,
          runningCount: service.running,
          pendingCount: 0,
          stoppable: service.stoppable,
          steady: service.running === service.desired,
          targetGroupArns: service.targetGroupArns,
          ...(service.spotShortAt && { spotCapacityShortAt: service.spotShortAt })
        }
      );
    },
    setServiceDesiredCount: (_cluster, arn, desiredCount) =>
      changing(`desiredCount ${arn.slice(arn.lastIndexOf('/') + 1)} ${desiredCount}`, () => {
        services.get(arn)!.desired = desiredCount;
      }),
    countUnstoppedTasks: async (_cluster, arn) => {
      const service = services.get(arn);
      return service ? service.running + (service.stopping ?? 0) : 0;
    },
    describeScaling: async (resourceId) => {
      const flags = scaling.get(resourceId);
      return flags && { ...flags };
    },
    setScalingSuspended: (resourceId, suspended) =>
      changing(`suspend ${resourceId} ${Object.values(suspended).join(',')}`, () => {
        scaling.set(resourceId, { ...suspended });
        const bounds = scalingBounds.get(resourceId);
        const service = [...services.entries()].find(([arn]) => resourceId.endsWith(arn.slice(arn.lastIndexOf('/'))));
        if (bounds && service) {
          service[1].desired = Math.min(bounds.max, Math.max(bounds.min, service[1].desired));
        }
      }),
    countUnhealthyTargets: async (targetGroupArns) =>
      [...services.values()]
        .filter(({ targetGroupArns: own }) => own.some((arn) => targetGroupArns.includes(arn)))
        .reduce((total, { unhealthy }) => total + unhealthy, 0),
    describeCluster: async (id) => clusters.get(id) && { ...clusters.get(id)! },
    stopCluster: (id) => startStop(clusters, id, { from: 'available', to: 'stopping' }, 'stopCluster'),
    startCluster: (id) => startStop(clusters, id, { from: 'stopped', to: 'starting' }, 'startCluster'),
    describeInstance: async (id) => instances.get(id) && { ...instances.get(id)! },
    stopInstance: (id) => startStop(instances, id, { from: 'available', to: 'stopping' }, 'stopInstance'),
    startInstance: (id) => startStop(instances, id, { from: 'stopped', to: 'starting' }, 'startInstance'),
    describeGroup: async (name) => groups.get(name) && { ...groups.get(name)! },
    setGroupSize: (name, { minSize, desiredCapacity }) =>
      changing(`groupSize ${name} ${minSize}/${desiredCapacity}`, () => {
        Object.assign(groups.get(name)!, { minSize, desiredCapacity });
      }),
    putMetric: async ({ name, value }) => {
      metrics.push({ name, value });
    },
    readNatHeartbeat: async (parameterName) => heartbeats.get(parameterName),
    getRouteTarget: async (_apiId, routeId) => routes.get(routeId),
    setRouteTarget: (_apiId, routeId, target) =>
      changing(`route ${routeId} ${target}`, () => {
        routes.set(routeId, target);
      }),
    getRuleForward: async (ruleArn) => {
      const rule = rules.get(ruleArn);
      return rule === 'other' || !rule ? rule : structuredClone(rule);
    },
    setRuleForward: (ruleArn, { groups, order }) =>
      changing(
        `rule ${ruleArn} ${groups.map(({ targetGroupArn, weight }) => `${targetGroupArn}:${weight}`).join(',')}`,
        () => {
          rules.set(ruleArn, { groups: structuredClone(groups), order: order ?? 1 });
        }
      )
  };

  return {
    aws,
    services,
    scaling,
    clusters,
    instances,
    groups,
    changes,
    metrics,
    routes,
    rules,
    refuse,
    noAnswer,
    heartbeats,
    natSilent,
    scalingBounds,
    /** AWS catches up with what was asked of it. */
    settle: () => {
      for (const service of services.values()) service.running = service.desired;
      for (const databases of [clusters, instances]) {
        for (const database of databases.values()) {
          if (database.status === 'stopping') database.status = 'stopped';
          if (database.status === 'starting') database.status = 'available';
        }
      }
      for (const [name, group] of groups) {
        // A group that grows gets new instances; one that shrinks to 0 loses them all.
        if (group.inService !== group.desiredCapacity) {
          group.inServiceIds = Array.from({ length: group.desiredCapacity }, () => `i-${name}-${++launched}`);
        }
        group.instances = group.desiredCapacity;
        group.inService = group.desiredCapacity;
        if (name === 'shop-staging-nat-0' && group.inServiceIds[0] && !natSilent.has(name)) {
          heartbeats.set(NAT_HEARTBEAT_PARAMETER, { instanceId: group.inServiceIds[0], atMs: clock() });
        }
      }
    }
  };
};

export const FAKE_STAGE_SETTINGS: StagePowerSettings = {
  awakeHours: {
    timezone: 'Europe/Prague',
    days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
    from: '08:00',
    to: '19:00'
  },
  targets: [
    {
      kind: 'service',
      resourceName: 'api',
      logicalId: 'ApiEcsService',
      needs: ['auroraDb', 'NAT instance 1', 'NAT instance 2'],
      clusterLogicalId: 'ApiEcsCluster'
    },
    {
      kind: 'service',
      resourceName: 'worker',
      logicalId: 'WorkerEcsService',
      needs: ['mainDb'],
      clusterLogicalId: 'WorkerEcsCluster'
    },
    { kind: 'cluster', resourceName: 'auroraDb', logicalId: 'AuroraDbCluster' },
    { kind: 'instance', resourceName: 'mainDb', logicalId: 'MainDbInstance' },
    {
      kind: 'group',
      use: 'nat',
      resourceName: 'NAT instance 1',
      logicalId: 'NatAsg0',
      heartbeatParameter: NAT_HEARTBEAT_PARAMETER
    },
    // A second zone this stack does not have.
    {
      kind: 'group',
      use: 'nat',
      resourceName: 'NAT instance 2',
      logicalId: 'NatAsg1',
      heartbeatParameter: '/stp/shop-staging/nat-1'
    },
    { kind: 'group', use: 'bastion', resourceName: 'bastion', logicalId: 'BastionAsg' }
  ],
  stillBilling: [
    {
      resourceName: 'api.loadBalancer',
      reason: 'AWS bills a load balancer by the hour, used or not. It cannot be stopped.',
      monthlyUsd: null
    }
  ]
};

/** `whenIdle` for the fake stage: the API's route and load balancer rule swap to the waker. */
export const FAKE_WHEN_IDLE: WhenIdleSettings = {
  afterMinutes: 30,
  backgroundRequestsPerMinute: 3,
  entryPoints: [{ kind: 'http-api', resourceName: 'api', logicalId: 'ApiHttpApi' }],
  queues: [{ resourceName: 'jobs', logicalId: 'JobsQueue' }],
  swaps: [
    {
      kind: 'http-api-route',
      resourceName: 'api',
      apiLogicalId: 'ApiHttpApi',
      routeLogicalId: 'ApiRoute',
      integrationLogicalId: 'ApiIntegration',
      wakerIntegrationLogicalId: 'WakerIntegration'
    },
    {
      kind: 'listener-rule',
      resourceName: 'api',
      ruleLogicalId: 'ApiRule',
      targetGroupLogicalId: 'ApiTargetGroup',
      wakerTargetGroupLogicalId: 'WakerTargetGroup'
    }
  ]
};
