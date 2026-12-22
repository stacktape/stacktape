import type { StacktapeConfig } from '@stacktape/config';
// ── Flow layers ──
// Each node is assigned a layer based on its role in the request/data flow.
// Layer 0 = external, Layer 5 = data stores. This drives the left-to-right layout.

export type FlowLayer = 'external' | 'edge' | 'ingress' | 'compute' | 'integration' | 'data';

// Subnet placement within VPC (or null for non-VPC resources). Stacktape creates only
// two subnet tiers: public (always, 3 AZs) and private (only when something needs it:
// a container service with usePrivateSubnetsWithNAT, an AgentCore runtime in VPC mode,
// or VPC functions once `stackConfig.nat` is set). There is no isolated/data tier.
type SubnetType = 'public' | 'private' | null;

/**
 * `security` covers controls that sit in front of a resource rather than carrying its traffic: a firewall attached
 * with `useFirewall`, or a user pool that signs the tokens a gateway checks.
 */
export type EdgeSemantic = 'request' | 'event' | 'dependency' | 'egress' | 'security';

export type TopologyNode = {
  id: string;
  label: string;
  resourceType: string;
  layer: FlowLayer;
  subnet: SubnetType;
  implicit?: boolean | undefined;
  /** Short type line under the name, e.g. "Aurora Postgres · 2 instances". */
  typeLabel?: string | undefined;
  /**
   * The host's plain name for a declared resource ("Postgres database"), drawn as its name with `label` under it in
   * place of the type line. Set by `buildDiagramModel` from its `resourceTitles`.
   */
  title?: string | undefined;
  /** Copies the resource really runs (tasks, instances, NAT gateways); absent for one. */
  replicas?: { min: number; max: number } | undefined;
  // Reachable only from inside the VPC (internal load balancers) — no user edge.
  internal?: boolean | undefined;
  /** A data store whose accessibility mode lets the internet connect to it. */
  isPublic?: boolean | undefined;
  // Resource-specific reachability note appended to the type description in tooltips
  // (e.g. which accessibility mode a database uses and what that means).
  accessNote?: string | undefined;
  /** What to change in the config to close a data store that is open to the internet. */
  accessFix?: string | undefined;
  /** Set on a role group's node (see `grouping.ts`): the resources it stands for, in declaration order. */
  memberIds?: string[] | undefined;
  /**
   * Triggers a function or batch job declares whose sender is not drawn: an external queue, topic or stream given by
   * ARN, an existing MSK or self-managed Kafka topic, a CloudWatch alarm or log group, a resource the config lacks.
   */
  undrawnTriggers?: UndrawnTrigger[] | undefined;
};

/** A declared trigger with no node to draw it from. `key` identifies its sender, so grouping can tell senders apart. */
export type UndrawnTrigger = {
  key: string;
  /** The sender's name as far as the config says it, e.g. a queue name taken from its ARN. */
  name: string;
  /** The sender's resource type, or the event type when there is none. */
  type: string;
  /** How the panel lists it: "payments-queue · poll". */
  text: string;
};

export type TopologyEdge = {
  id: string;
  from: string;
  to: string;
  label?: string | undefined;
  semantic: EdgeSemantic;
  // Plain-English explanation of the communication (sync/async, push/pull, what is
  // configured) shown in the hover tooltip.
  description?: string | undefined;
  /** On a connector merged by grouping: how many it stands for, and a short count such as "used by 7 of 18". */
  count?: number | undefined;
  summary?: string | undefined;
};

/**
 * One configured trigger of a workload: an API route, a queue subscription, a schedule. A function behind two routes of
 * one API has one edge from that API and two triggers. The side panel lists them, and grouping counts routes with them.
 */
export type TopologyTrigger = {
  from: string;
  to: string;
  semantic: EdgeSemantic;
  /** What starts the target, as its config says it: "GET /orders", "rate(1 hour)", "poll", "Query.user". */
  summary: string;
  /** A request route on an API or load balancer, for the source's route table. */
  route?: { method: string; path: string; authorizer?: string | undefined } | undefined;
};

export type DiagramTopology = {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  triggers: TopologyTrigger[];
  hasVpc: boolean;
  hasPublicIngress: boolean;
};

// ── Resource type sets ──

const SSR_WEBS = new Set([
  'nextjs-web',
  'astro-web',
  'nuxt-web',
  'sveltekit-web',
  'solidstart-web',
  'tanstack-web',
  'remix-web'
]);

const SSR_FRAMEWORK_NAMES: Record<string, string> = {
  'nextjs-web': 'Next.js',
  'astro-web': 'Astro',
  'nuxt-web': 'Nuxt',
  'sveltekit-web': 'SvelteKit',
  'solidstart-web': 'SolidStart',
  'tanstack-web': 'TanStack Start',
  'remix-web': 'Remix'
};

const CONTAINER_SERVICES = new Set(['web-service', 'private-service', 'worker-service', 'multi-container-workload']);

/** Data stores in the VPC that a bastion reaches when they are not open to the internet (`bastionTunnels`). */
const TUNNEL_TARGET_TYPES = new Set(['relational-database', 'redis-cluster', 'open-search-domain']);

// Convex's backend is a container workload the CLI creates with `usePrivateSubnetsWithNAT: false`, so it runs in the
// public subnets like a batch job or bastion.
const VPC_COMPUTE = new Set([...CONTAINER_SERVICES, 'batch-job', 'bastion', 'convex']);

const INTEGRATION_TYPES = new Set([
  'sqs-queue',
  'sns-topic',
  'event-bus',
  'kinesis-stream',
  'kafka-cluster',
  'state-machine',
  'email-sender',
  // AgentCore tools an agent runtime calls; they sit beside the runtime's other integrations.
  'agentcore-browser',
  'agentcore-code-interpreter'
]);

const DATA_TYPES = new Set([
  'relational-database',
  'dsql-database',
  'dynamo-db-table',
  'redis',
  'mongo-db-atlas-cluster',
  'upstash-redis',
  'open-search-domain',
  'bucket',
  'efs-filesystem',
  'agentcore-memory',
  'user-auth-pool'
]);

const INGRESS_TYPES = new Set([
  'http-api-gateway',
  'websocket-api-gateway',
  'appsync-api',
  'application-load-balancer',
  'network-load-balancer',
  'agentcore-gateway'
]);

// Ingress types a user reaches over the internet (AgentCore gateways are called by agents, not people).
const USER_FACING_INGRESS = new Set([
  'http-api-gateway',
  'websocket-api-gateway',
  'appsync-api',
  'application-load-balancer',
  'network-load-balancer'
]);

/**
 * Resource types that are not drawn.
 *
 * Synthetic tests and uptime checks watch a URL from outside the request path, and their target is a URL string,
 * not a resource reference, so there is nothing truthful to connect them to. A custom-resource instance is a single
 * deploy-time call of its definition with no runtime presence; the definition's node counts its instances instead.
 */
const HIDDEN_TYPES = new Set(['synthetic-test', 'uptime-check', 'custom-resource-instance']);

// connectTo targets that make an AgentCore runtime run in VPC mode (private subnets): the CLI opens security groups
// only for these (resolveConnectToList → accessToResourcesPotentiallyRequiringSecurityGroupCreation).
const VPC_ONLY_CONNECT_TARGETS = new Set(['relational-database', 'redis']);

// The shared implicit node representing EventBridge schedules. The `--` suffix
// cannot collide with user resource names (they never contain `--`).
const SCHEDULE_NODE_ID = 'schedule--implicit';

// ── Helpers ──

// The host's configuration may be partly written or invalid while someone edits it, so the topology reads it as
// parsed data: every value is checked where it is used.
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** The value at `path`, or `undefined` where a step is missing, the way `?.` reads at every step. */
const read = (value: unknown, ...path: string[]): unknown => {
  let current = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = Reflect.get(current, key);
  }
  return current;
};
const stringOf = (value: unknown) => (typeof value === 'string' ? value : undefined);
/** A configured value as the diagram writes it: text as it is, and `fallback` where the value is missing. */
const display = (value: unknown, fallback: string): string =>
  value === undefined || value === null ? fallback : typeof value === 'string' ? value : stableKey(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A resource of the configuration: an object with its `type`; everything else in it is read where it is used. */
type DeclaredResource = Record<string, unknown> & { type: string };
const isDeclaredResource = (value: unknown): value is DeclaredResource =>
  isRecord(value) && typeof value.type === 'string' && value.type !== '';

const getProps = (resource: unknown): Record<string, unknown> => {
  const properties = read(resource, 'properties');
  return isRecord(properties) ? properties : {};
};
const getField = (resource: unknown, key: string) => read(resource, key) ?? read(resource, 'properties', key);

/** The EFS file systems a resource mounts (`volumeMounts` of type `efs`), its own and its containers'. */
const getEfsMounts = (resource: unknown): Array<{ filesystem: string; path?: string }> => {
  const containers = getField(resource, 'containers');
  const lists = [
    getField(resource, 'volumeMounts'),
    ...(containers && typeof containers === 'object'
      ? Object.values(containers).map((container: unknown) => read(container, 'volumeMounts'))
      : [])
  ];
  return lists.flatMap((list) =>
    listOf(list).flatMap((mount) => {
      const filesystem = stringOf(read(mount, 'properties', 'efsFilesystemName'));
      const path = stringOf(read(mount, 'properties', 'mountPath'));
      return read(mount, 'type') === 'efs' && filesystem !== undefined
        ? [{ filesystem, ...(path !== undefined ? { path } : {}) }]
        : [];
    })
  );
};
const getLoadBalancerName = (value: unknown) => stringOf(read(value, 'loadBalancerName'));

const getAccessibilityMode = (resource: unknown) => {
  const props = getProps(resource);
  return read(props, 'accessibility', 'accessibilityMode') ?? props.accessibilityMode;
};

const getConnectToNames = (resource: unknown): string[] => {
  const connectTo = getField(resource, 'connectTo');
  if (!Array.isArray(connectTo)) return [];
  return connectTo
    .map((target: unknown) => (typeof target === 'string' ? target : read(target, 'name')))
    .filter((name: unknown): name is string => typeof name === 'string');
};

// ── Layer assignment ──
// Determines the flow layer based on resource type (semantic default).
// Implicit nodes (user, CDN, NAT gateway, per-service ingress) set their layer explicitly.

const getLayer = ({ type }: { type: string }): FlowLayer => {
  if (
    SSR_WEBS.has(type) ||
    type === 'hosting-bucket' ||
    type === 'edge-lambda-function' ||
    type === 'web-app-firewall'
  ) {
    return 'edge';
  }

  if (INGRESS_TYPES.has(type)) return 'ingress';
  if (INTEGRATION_TYPES.has(type)) return 'integration';
  if (DATA_TYPES.has(type)) return 'data';

  // Functions, containers, batch jobs, deployment scripts, custom-resource handlers, Convex, agent runtimes and CDK
  // constructs all run code.
  return 'compute';
};

// ── Subnet assignment ──
// Determines which VPC subnet a resource belongs to, or null if outside VPC.
// Verified against the CLI synthesizer: databases, Redis caches, EFS mount targets,
// load balancers and Kafka clusters all live in the PUBLIC subnets — accessibility modes
// only change security-group ingress rules, never the subnet placement.

const isAgentRuntimeInVpc = ({ resource, resources }: { resource: unknown; resources: Record<string, unknown> }) =>
  getConnectToNames(resource).some((name) =>
    VPC_ONLY_CONNECT_TARGETS.has(stringOf(read(resources[name], 'type')) ?? '')
  );

const getSubnet = ({
  type,
  resource,
  resources,
  vpcFunctionsUsePrivateSubnets
}: {
  type: string;
  resource: unknown;
  resources: Record<string, unknown>;
  vpcFunctionsUsePrivateSubnets: boolean;
}): SubnetType => {
  const props = getProps(resource);

  if (VPC_COMPUTE.has(type)) {
    return CONTAINER_SERVICES.has(type) && props.usePrivateSubnetsWithNAT ? 'private' : 'public';
  }

  // Always inside the VPC, whatever the accessibility mode.
  if (type === 'relational-database' || type === 'redis' || type === 'efs-filesystem' || type === 'kafka-cluster') {
    return 'public';
  }

  // OpenSearch joins the VPC only in vpc/scoping modes; in internet mode (default) the
  // domain runs outside the VPC entirely.
  if (type === 'open-search-domain') {
    const mode = getAccessibilityMode(resource);
    return mode === 'vpc' || mode === 'scoping-workloads-in-vpc' ? 'public' : null;
  }

  if ((type === 'function' || type === 'durable-workflow' || type === 'deployment-script') && props.joinDefaultVpc) {
    return vpcFunctionsUsePrivateSubnets ? 'private' : 'public';
  }

  // AWS offers AgentCore's VPC mode only in private subnets with NAT.
  if (type === 'agentcore-runtime' && isAgentRuntimeInVpc({ resource, resources })) {
    return 'private';
  }

  if (type === 'application-load-balancer' || type === 'network-load-balancer') {
    return 'public';
  }

  return null;
};

// Reachability notes appended to tooltips — this is where accessibility modes surface,
// since they change security-group rules rather than placement.
const getAccessNote = ({ type, resource }: { type: string; resource: unknown }): string | undefined => {
  if (type === 'relational-database') {
    const mode = getAccessibilityMode(resource) || 'internet';
    if (mode === 'internet') {
      return 'Open to the internet, which is the default mode. Only its credentials protect it.';
    }
    if (mode === 'vpc') return 'Anything inside the VPC can connect. The internet cannot.';
    if (mode === 'scoping-workloads-in-vpc') return 'Only resources that list it in connectTo can connect.';
    if (mode === 'whitelisted-ips-only') return 'Only the IP addresses listed in whitelistedIps can connect.';
  }

  if (type === 'mongo-db-atlas-cluster') {
    const mode = getAccessibilityMode(resource) || 'internet';
    if (mode === 'internet') {
      return 'Open to the internet, which is the default mode. Only its credentials protect it.';
    }
    if (mode === 'whitelisted-ips-only') return 'Only the IP addresses listed in whitelistedIps can connect.';
    return 'Only your VPC can connect, over a private connection.';
  }

  if (type === 'redis') {
    const mode = getAccessibilityMode(resource) || 'vpc';
    return mode === 'scoping-workloads-in-vpc'
      ? 'Only resources that list it in connectTo can connect.'
      : 'Anything inside the VPC can connect. The internet cannot.';
  }

  if (type === 'open-search-domain') {
    const mode = getAccessibilityMode(resource) || 'internet';
    if (mode === 'internet') return 'Open to the internet, which is the default mode.';
    return mode === 'scoping-workloads-in-vpc'
      ? 'Only resources that list it in connectTo can connect.'
      : 'Anything inside the VPC can connect. The internet cannot.';
  }

  if (type === 'upstash-redis') {
    return 'Reached over the internet. Its password or token protects it, not a security group.';
  }

  if (type === 'dsql-database') {
    return 'Its address is public. Every connection must sign in with an AWS token.';
  }

  if (type === 'kafka-cluster') {
    return 'Only resources that list it in connectTo can reach it, and they sign in with AWS permissions.';
  }

  if (type === 'private-service') {
    const lbType = read(getProps(resource), 'loadBalancing', 'type');
    if (lbType !== 'application-load-balancer') {
      return 'Other services in the stack reach it by a private name. It has no load balancer.';
    }
  }

  if (
    (type === 'application-load-balancer' || type === 'network-load-balancer') &&
    getProps(resource).interface === 'internal'
  ) {
    return 'An internal load balancer. Only resources inside the VPC can reach it.';
  }

  return undefined;
};

/** For a database that its mode opens to the internet: the setting that closes it. */
const getAccessFix = ({ type, resource }: { type: string; resource: unknown }): string | undefined => {
  // An OpenSearch domain cannot change between the internet and the VPC after it is created, so there is no setting
  // to point at.
  if (type !== 'relational-database') return undefined;
  if ((getAccessibilityMode(resource) || 'internet') !== 'internet') return undefined;
  return 'To close it, set accessibility.accessibilityMode to "scoping-workloads-in-vpc". Then only resources that list it in connectTo can connect.';
};

// Accessibility modes that let anyone on the internet open a connection. Relational databases, OpenSearch and
// MongoDB Atlas default to `internet`; `whitelisted-ips-only` admits only listed addresses.
const isInternetReachable = ({ type, resource }: { type: string; resource: unknown }) => {
  if (type !== 'relational-database' && type !== 'open-search-domain' && type !== 'mongo-db-atlas-cluster') {
    return false;
  }
  return (getAccessibilityMode(resource) || 'internet') === 'internet';
};

const isInternalLoadBalancer = ({ type, resource }: { type: string; resource: unknown }) =>
  (type === 'application-load-balancer' || type === 'network-load-balancer') &&
  getProps(resource).interface === 'internal';

// ── Replicas and type lines ──

const getContainerTasks = (resource: unknown) => {
  const scaling = getProps(resource).scaling;
  const min = Math.max(1, Number(read(scaling, 'minInstances')) || 1);
  const max = Math.max(min, Number(read(scaling, 'maxInstances')) || min);
  return { min, max };
};

/** Instances in the database cluster: the writer plus its readers, exactly as configured. */
const getDatabaseInstances = (resource: unknown) => {
  const engine = getProps(resource).engine;
  const type = stringOf(read(engine, 'type')) ?? '';
  const instances = read(engine, 'properties', 'instances');
  const readReplicas = read(engine, 'properties', 'readReplicas');
  if (type === 'aurora-postgresql' || type === 'aurora-mysql') {
    return Math.max(1, Array.isArray(instances) ? instances.length : 1);
  }
  if (type.endsWith('-serverless-v2')) {
    return 1 + Math.max(0, Number(read(engine, 'properties', 'serverlessReadersCount')) || 0);
  }
  if (type.endsWith('-serverless')) return 1;
  return 1 + (Array.isArray(readReplicas) ? readReplicas.length : 0);
};

const getReplicas = ({ type, resource }: { type: string; resource: unknown }) => {
  if (CONTAINER_SERVICES.has(type)) {
    const tasks = getContainerTasks(resource);
    return tasks.max > 1 ? tasks : undefined;
  }
  if (type === 'relational-database') {
    const instances = getDatabaseInstances(resource);
    return instances > 1 ? { min: instances, max: instances } : undefined;
  }
  return undefined;
};

const ENGINE_NAMES: Record<string, string> = {
  postgres: 'Postgres',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  'oracle-ee': 'Oracle',
  'oracle-se2': 'Oracle',
  'sqlserver-ee': 'SQL Server',
  'sqlserver-ex': 'SQL Server',
  'sqlserver-se': 'SQL Server',
  'sqlserver-web': 'SQL Server',
  'aurora-postgresql': 'Aurora Postgres',
  'aurora-mysql': 'Aurora MySQL',
  'aurora-postgresql-serverless': 'Aurora Serverless Postgres',
  'aurora-mysql-serverless': 'Aurora Serverless MySQL',
  'aurora-postgresql-serverless-v2': 'Aurora Serverless Postgres',
  'aurora-mysql-serverless-v2': 'Aurora Serverless MySQL'
};

const TYPE_LABELS: Record<string, string> = {
  function: 'Function',
  'durable-workflow': 'Durable workflow',
  'deployment-script': 'Deployment script',
  'batch-job': 'Batch job',
  bastion: 'Bastion host',
  'custom-resource-definition': 'Custom resource',
  'aws-cdk-construct': 'CDK construct',
  convex: 'Convex backend',
  'agentcore-runtime': 'Agent runtime',
  'agentcore-browser': 'Agent browser',
  'agentcore-code-interpreter': 'Code interpreter',
  'agentcore-memory': 'Agent memory',
  'agentcore-gateway': 'MCP gateway',
  'dsql-database': 'Aurora DSQL',
  'dynamo-db-table': 'DynamoDB table',
  redis: 'Redis',
  'upstash-redis': 'Upstash Redis',
  'mongo-db-atlas-cluster': 'MongoDB Atlas',
  'open-search-domain': 'OpenSearch',
  bucket: 'Bucket',
  'efs-filesystem': 'File system',
  'hosting-bucket': 'Static site · CDN',
  'http-api-gateway': 'HTTP API',
  'websocket-api-gateway': 'WebSocket API',
  'appsync-api': 'GraphQL API',
  'network-load-balancer': 'Network load balancer',
  'sns-topic': 'Topic',
  'event-bus': 'Event bus',
  'kinesis-stream': 'Kinesis stream',
  'kafka-cluster': 'Kafka cluster',
  'state-machine': 'State machine',
  'email-sender': 'Email (SES)',
  'user-auth-pool': 'User pool',
  'edge-lambda-function': 'Edge function',
  cloudfront: 'CDN',
  schedule: 'EventBridge schedule',
  user: 'Internet'
};

const CONTAINER_NAMES: Record<string, string> = {
  'web-service': 'Web service',
  'private-service': 'Private service',
  'worker-service': 'Worker service',
  'multi-container-workload': 'Containers'
};

const formatTasks = ({ min, max }: { min: number; max: number }) =>
  min === max ? `${min} task${min === 1 ? '' : 's'}` : `${min}–${max} tasks`;

const getTypeLabel = ({ type, resource }: { type: string; resource: unknown }): string => {
  const props = getProps(resource);

  if (CONTAINER_SERVICES.has(type)) {
    const tasks = getContainerTasks(resource);
    return tasks.max > 1 ? `${CONTAINER_NAMES[type]} · ${formatTasks(tasks)}` : CONTAINER_NAMES[type];
  }
  if (type === 'relational-database') {
    const name = ENGINE_NAMES[stringOf(read(props.engine, 'type')) ?? ''] ?? 'Database';
    const instances = getDatabaseInstances(resource);
    return instances > 1 ? `${name} · ${instances} instances` : name;
  }
  if (SSR_WEBS.has(type)) return `${SSR_FRAMEWORK_NAMES[type]} site · CDN`;
  if (type === 'application-load-balancer') {
    return props.interface === 'internal' ? 'Internal load balancer' : 'Load balancer';
  }
  if (type === 'sqs-queue') return props.fifoEnabled ? 'FIFO queue' : 'Queue';
  if (type === 'web-app-firewall') return props.scope === 'cdn' ? 'Firewall · CDN' : 'Firewall';
  return TYPE_LABELS[type] ?? type;
};

const isFunctionPubliclyReachable = (resource: unknown) => {
  const events = getField(resource, 'events');
  const url = getField(resource, 'url');
  return Boolean(read(url, 'enabled') || listOf(events).some((event) => read(event, 'type') === 'http-api-gateway'));
};

const isCdnEnabled = (cdn: unknown) => Boolean(cdn && read(cdn, 'enabled') !== false);

const extractResourceParamReferences = ({ value }: { value: unknown }): string[] => {
  const references = new Set<string>();
  const scan = (candidate: unknown) => {
    if (typeof candidate === 'string') {
      const resourceParamRegex = /\$ResourceParam\s*\(\s*(['"])(.*?)\1\s*,/g;
      for (const match of candidate.matchAll(resourceParamRegex)) {
        if (match[2]) references.add(match[2]);
      }
      return;
    }

    if (Array.isArray(candidate)) {
      for (const item of candidate) scan(item);
      return;
    }

    if (candidate && typeof candidate === 'object') {
      for (const item of Object.values(candidate)) scan(item);
    }
  };

  scan(value);
  return Array.from(references);
};

// ── Declared triggers ──

const lastArnPart = (arn: string) => arn.split(/[:/]/).findLast(Boolean) ?? arn;

/** A stable string for any value, so an unknown trigger type still gets a deterministic identity. */
const stableKey = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableKey).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${key}:${stableKey((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return String(value);
};

/**
 * Who sends one declared event, whether or not the diagram can draw it: the node it comes from when the config names a
 * resource (`sourceId`), and otherwise a key that identifies the external sender. Every event type of a function or
 * batch job is covered; an unknown type is identified by its whole configuration.
 */
const describeDeclaredTrigger = (event: unknown): UndrawnTrigger & { sourceId?: string | undefined } => {
  const rawProps = read(event, 'properties') ?? {};
  const props = isRecord(rawProps) ? rawProps : {};
  const type = stringOf(read(event, 'type')) ?? 'unknown';
  const named = (sourceId: unknown, sourceType: string, text: string) => {
    const name = typeof sourceId === 'string' ? sourceId : '?';
    return { key: `${type}:${name}`, sourceId: name, name, type: sourceType, text: `${name} · ${text}` };
  };
  const byArn = (arn: unknown, sourceType: string, verb: string, name?: string) => {
    const value = typeof arn === 'string' ? arn : stableKey(arn);
    const label = name ?? lastArnPart(value);
    return { key: `${type}:${value}`, name: label, type: sourceType, text: `${label} · ${verb}` };
  };
  const referenced = (value: unknown) => extractResourceParamReferences({ value })[0];

  switch (type) {
    case 'http-api-gateway':
      return named(
        props.httpApiGatewayName,
        'http-api-gateway',
        `${display(props.method, 'ANY')} ${display(props.path, '/')}`
      );
    case 'websocket-api-gateway':
      return named(
        props.websocketApiGatewayName,
        'websocket-api-gateway',
        `route ${display(props.routeKey, '$default')}`
      );
    case 'appsync-api':
      return named(props.appsyncApiName, 'appsync-api', display(props.field, 'resolver'));
    case 'application-load-balancer':
    case 'network-load-balancer':
      return named(
        getLoadBalancerName(props),
        type,
        joinList(props.paths) ?? `port ${display(props.listenerPort, 'default')}`
      );
    case 'sqs':
      return props.sqsQueueName
        ? named(props.sqsQueueName, 'sqs-queue', 'poll')
        : byArn(props.sqsQueueArn, 'sqs-queue', 'poll');
    case 'sns':
      return props.snsTopicName
        ? named(props.snsTopicName, 'sns-topic', 'push')
        : byArn(props.snsTopicArn, 'sns-topic', 'push');
    case 'kinesis-stream':
      return props.kinesisStreamName
        ? named(props.kinesisStreamName, 'kinesis-stream', 'stream')
        : byArn(props.streamArn, 'kinesis-stream', 'stream');
    case 'dynamo-db-stream': {
      const table = referenced(props.streamArn);
      if (table) return named(table, 'dynamo-db-table', 'stream');
      const name = typeof props.streamArn === 'string' ? props.streamArn.match(/table\/([^/]+)/)?.[1] : undefined;
      return byArn(props.streamArn, 'dynamo-db-table', 'stream', name);
    }
    case 's3': {
      const bucket = referenced(props.bucketArn);
      return bucket ? named(bucket, 'bucket', 'trigger') : byArn(props.bucketArn, 'bucket', 'trigger');
    }
    case 'schedule':
      return {
        key: 'schedule',
        sourceId: SCHEDULE_NODE_ID,
        name: 'Schedule',
        type: 'schedule',
        text: typeof props.scheduleRate === 'string' ? props.scheduleRate : 'schedule'
      };
    case 'event-bus':
      if (props.eventBusName) return named(props.eventBusName, 'event-bus', 'event');
      return props.useDefaultBus
        ? { key: 'event-bus:default', name: 'default event bus', type: 'event-bus', text: 'default event bus · event' }
        : byArn(props.eventBusArn, 'event-bus', 'event');
    case 'kafka-topic': {
      if (props.kafkaClusterName)
        return named(props.kafkaClusterName, 'kafka-cluster', `topic ${display(props.topicName, '?')}`);
      const custom = props.customKafkaConfiguration;
      const topic = display(read(custom, 'topicName') ?? props.topicName, '?');
      const cluster = display(props.mskClusterArn, stableKey(read(custom, 'bootstrapServers')));
      return { key: `${type}:${cluster}:${topic}`, name: topic, type: 'kafka-cluster', text: `Kafka topic ${topic}` };
    }
    case 'cloudwatch-alarm':
      return byArn(props.alarmName, 'cloudwatch-alarm', 'alarm', display(props.alarmName, '?'));
    case 'cloudwatch-log': {
      const logGroup =
        typeof props.logGroupArn === 'string' ? props.logGroupArn.match(/log-group:([^:]+)/)?.[1] : undefined;
      return byArn(props.logGroupArn, 'cloudwatch-log', 'log events', logGroup);
    }
    default:
      return { key: `${type}:${stableKey(rawProps)}`, name: type, type, text: `${type} trigger` };
  }
};

// ── Graph builder helpers ──

const addNode = ({ nodeMap, node }: { nodeMap: Map<string, TopologyNode>; node: TopologyNode }) => {
  if (!nodeMap.has(node.id)) {
    nodeMap.set(node.id, node);
  }
};

const addEdge = ({
  edgeMap,
  nodeMap,
  from,
  to,
  label,
  semantic,
  description
}: {
  edgeMap: Map<string, TopologyEdge>;
  nodeMap: Map<string, TopologyNode>;
  from: string;
  to: string;
  label?: string | undefined;
  semantic: EdgeSemantic;
  description?: string | undefined;
}) => {
  if (!nodeMap.has(from) || !nodeMap.has(to) || from === to) return;
  const key = `${from}->${to}::${semantic}::${label || ''}`;
  if (!edgeMap.has(key)) {
    edgeMap.set(key, {
      id: `edge-${key.replace(/[^a-zA-Z0-9-]/g, '-')}`,
      from,
      to,
      label,
      semantic,
      description
    });
  }
};

type GraphMaps = {
  edgeMap: Map<string, TopologyEdge>;
  nodeMap: Map<string, TopologyNode>;
  triggers: TopologyTrigger[];
};

const addTrigger = ({ nodeMap, triggers, trigger }: GraphMaps & { trigger: TopologyTrigger }) => {
  if (!nodeMap.has(trigger.from) || !nodeMap.has(trigger.to) || trigger.from === trigger.to) return;
  const duplicate = triggers.some(
    (existing) =>
      existing.from === trigger.from &&
      existing.to === trigger.to &&
      existing.semantic === trigger.semantic &&
      existing.summary === trigger.summary
  );
  if (!duplicate) triggers.push(trigger);
};

/** The name of the user pool or function that checks a route's callers, or IAM. */
const getAuthorizerName = (authorizer: unknown): string | undefined => {
  const type = read(authorizer, 'type');
  if (type === 'cognito') return display(read(authorizer, 'properties', 'userPoolName'), 'Cognito');
  if (type === 'lambda') return display(read(authorizer, 'properties', 'functionName'), 'Lambda');
  if (type === 'aws-iam') return 'IAM';
  return undefined;
};

const joinList = (value: unknown) =>
  Array.isArray(value) && value.length > 0 ? value.filter((item) => typeof item === 'string').join(', ') : undefined;

type EventTargetKind = 'function' | 'batch-job' | 'container';

// Batch-job events are wired through a hidden trigger lambda that Stacktape synthesizes
// (queue → trigger function → AWS Batch SubmitJob → job) — the tooltip should not imply
// a direct subscription.
const getBatchSuffix = (targetKind: EventTargetKind) =>
  targetKind === 'batch-job' ? ' A small function that Stacktape creates receives it and submits the batch job.' : '';

const addScheduleEdge = ({
  edgeMap,
  nodeMap,
  triggers,
  nodeId,
  event,
  targetKind
}: GraphMaps & {
  nodeId: string;
  event: unknown;
  targetKind: EventTargetKind;
}) => {
  addNode({
    nodeMap,
    node: {
      id: SCHEDULE_NODE_ID,
      label: 'Schedule',
      resourceType: 'schedule',
      layer: 'external',
      subnet: null,
      implicit: true,
      typeLabel: TYPE_LABELS.schedule
    }
  });
  const scheduleRate = read(event, 'properties', 'scheduleRate');
  const label = typeof scheduleRate === 'string' && scheduleRate.length <= 20 ? scheduleRate : 'schedule';
  addEdge({
    edgeMap,
    nodeMap,
    from: SCHEDULE_NODE_ID,
    to: nodeId,
    label,
    semantic: 'event',
    description: `Starts the target on a schedule (${display(scheduleRate || undefined, 'see config')}). Nothing waits for the run to finish.${getBatchSuffix(targetKind)}`
  });
  addTrigger({
    edgeMap,
    nodeMap,
    triggers,
    trigger: {
      from: SCHEDULE_NODE_ID,
      to: nodeId,
      semantic: 'event',
      summary: typeof scheduleRate === 'string' ? scheduleRate : 'schedule'
    }
  });
};

/**
 * Authorizers on an HTTP API route: a Cognito authorizer checks tokens signed by a user pool, a Lambda authorizer
 * calls a function before every request it admits.
 */
const addAuthorizerEdges = ({
  edgeMap,
  nodeMap,
  triggers,
  gatewayId,
  authorizer
}: GraphMaps & { gatewayId: string; authorizer: unknown }) => {
  const type = read(authorizer, 'type');
  const userPoolName = stringOf(read(authorizer, 'properties', 'userPoolName'));
  const functionName = stringOf(read(authorizer, 'properties', 'functionName'));
  if (type === 'cognito' && userPoolName) {
    addEdge({
      edgeMap,
      nodeMap,
      from: gatewayId,
      to: userPoolName,
      label: 'JWT auth',
      semantic: 'security',
      description:
        'Protected routes accept only requests with a valid token from this user pool. The gateway rejects the rest with 401 before your code runs.'
    });
  }
  if (type === 'lambda' && functionName) {
    addEdge({
      edgeMap,
      nodeMap,
      from: gatewayId,
      to: functionName,
      label: 'authorizer',
      semantic: 'security',
      description:
        'Before a protected route runs, the gateway asks this function. The request goes ahead only if the function allows it.'
    });
    addTrigger({
      edgeMap,
      nodeMap,
      triggers,
      trigger: { from: gatewayId, to: functionName, semantic: 'security', summary: 'authorizer' }
    });
  }
};

const addEventEdges = ({
  edgeMap,
  nodeMap,
  triggers,
  nodeId,
  events,
  requestLabel,
  targetKind = 'function'
}: GraphMaps & {
  nodeId: string;
  events: unknown;
  requestLabel?: string | undefined;
  targetKind?: EventTargetKind;
}) => {
  if (!Array.isArray(events)) return;
  const batchSuffix = getBatchSuffix(targetKind);
  const graph: GraphMaps = { edgeMap, nodeMap, triggers };
  const trigger = (value: TopologyTrigger) => addTrigger({ ...graph, trigger: value });

  for (const event of events) {
    if (event.type === 'http-api-gateway' && event.properties?.httpApiGatewayName) {
      addEdge({
        edgeMap,
        nodeMap,
        from: event.properties.httpApiGatewayName,
        to: nodeId,
        label: requestLabel,
        semantic: 'request',
        description:
          targetKind === 'container'
            ? 'The gateway passes matching requests into the VPC over a private link (VPC Link), waits for the container’s answer and returns it.'
            : `For matching routes the gateway calls the target, waits for its answer and returns it to the caller.${batchSuffix}`
      });
      addAuthorizerEdges({
        ...graph,
        gatewayId: event.properties.httpApiGatewayName,
        authorizer: event.properties.authorizer
      });
      const method = event.properties.method === '*' || !event.properties.method ? 'ANY' : event.properties.method;
      const path = event.properties.path ?? '/';
      trigger({
        from: event.properties.httpApiGatewayName,
        to: nodeId,
        semantic: 'request',
        summary: `${method} ${path}`,
        route: { method, path, authorizer: getAuthorizerName(event.properties.authorizer) }
      });
    }

    if (event.type === 'websocket-api-gateway' && event.properties?.websocketApiGatewayName) {
      const gatewayId = event.properties.websocketApiGatewayName;
      addEdge({
        edgeMap,
        nodeMap,
        from: gatewayId,
        to: nodeId,
        semantic: 'request',
        description: `The gateway keeps each client connection open and calls the function for the ${event.properties.routeKey ?? 'configured'} route. The function can reply or send messages back over the connection.`
      });
      trigger({
        from: gatewayId,
        to: nodeId,
        semantic: 'request',
        summary: `route ${typeof event.properties.routeKey === 'string' ? event.properties.routeKey : '$default'}`
      });
      if (event.properties.authorizer?.type === 'lambda' && event.properties.authorizer.properties?.functionName) {
        addEdge({
          edgeMap,
          nodeMap,
          from: gatewayId,
          to: event.properties.authorizer.properties.functionName,
          label: 'authorizer',
          semantic: 'security',
          description:
            'When a client connects, the gateway asks this function and accepts the connection only if the function allows it.'
        });
        trigger({
          from: gatewayId,
          to: event.properties.authorizer.properties.functionName,
          semantic: 'security',
          summary: 'authorizer'
        });
      }
    }

    if (event.type === 'appsync-api' && event.properties?.appsyncApiName) {
      addEdge({
        edgeMap,
        nodeMap,
        from: event.properties.appsyncApiName,
        to: nodeId,
        label: event.properties.field,
        semantic: 'request',
        description:
          'AppSync calls the function to answer this GraphQL field and puts the result in the query response.'
      });
      trigger({
        from: event.properties.appsyncApiName,
        to: nodeId,
        semantic: 'request',
        summary: typeof event.properties.field === 'string' ? event.properties.field : 'resolver'
      });
    }

    if (event.type === 'application-load-balancer' || event.type === 'network-load-balancer') {
      const loadBalancerName = getLoadBalancerName(event.properties);
      if (loadBalancerName) {
        addEdge({
          edgeMap,
          nodeMap,
          from: loadBalancerName,
          to: nodeId,
          label: requestLabel,
          semantic: 'request',
          description: `The load balancer passes matching requests to this target, waits for its answer and returns it.${batchSuffix}`
        });
        if (event.type === 'network-load-balancer') {
          trigger({
            from: loadBalancerName,
            to: nodeId,
            semantic: 'request',
            summary: event.properties.listenerPort ? `port ${event.properties.listenerPort}` : 'TCP'
          });
        } else {
          const method = joinList(event.properties.methods) ?? 'ANY';
          const path = joinList(event.properties.paths) ?? '/*';
          trigger({
            from: loadBalancerName,
            to: nodeId,
            semantic: 'request',
            summary: `${method} ${path}`,
            route: { method, path }
          });
        }
      }
    }

    if (event.type === 'sqs' && event.properties?.sqsQueueName) {
      addEdge({
        edgeMap,
        nodeMap,
        from: event.properties.sqsQueueName,
        to: nodeId,
        label: 'poll',
        semantic: 'event',
        description: `AWS takes messages off the queue in batches and calls the target with them. A batch that fails is tried again.${batchSuffix}`
      });
      trigger({ from: event.properties.sqsQueueName, to: nodeId, semantic: 'event', summary: 'poll' });
    }

    if (event.type === 'sns' && event.properties?.snsTopicName) {
      addEdge({
        edgeMap,
        nodeMap,
        from: event.properties.snsTopicName,
        to: nodeId,
        label: 'push',
        semantic: 'event',
        description: `The topic sends each published message to this subscriber right away, as it does to every other subscriber.${batchSuffix}`
      });
      trigger({ from: event.properties.snsTopicName, to: nodeId, semantic: 'event', summary: 'push' });
    }

    if (event.type === 'kinesis-stream' && event.properties?.kinesisStreamName) {
      addEdge({
        edgeMap,
        nodeMap,
        from: event.properties.kinesisStreamName,
        to: nodeId,
        label: 'stream',
        semantic: 'event',
        description: `The target reads records from the stream in order, in batches.${batchSuffix}`
      });
      trigger({ from: event.properties.kinesisStreamName, to: nodeId, semantic: 'event', summary: 'stream' });
    }

    if (event.type === 'kafka-topic' && event.properties?.kafkaClusterName) {
      addEdge({
        edgeMap,
        nodeMap,
        from: event.properties.kafkaClusterName,
        to: nodeId,
        label: 'stream',
        semantic: 'event',
        description: `AWS reads the ${event.properties.topicName ?? 'configured'} topic and calls the function with batches of records.`
      });
      trigger({
        from: event.properties.kafkaClusterName,
        to: nodeId,
        semantic: 'event',
        summary: event.properties.topicName ? `topic ${event.properties.topicName}` : 'stream'
      });
    }

    // Stream/bucket integrations reference ARNs, which in Stacktape configs are usually
    // written as $ResourceParam('<name>', 'streamArn'/'arn') directives — resolve the
    // referenced resource name from the directive.
    if (event.type === 'dynamo-db-stream' && event.properties?.streamArn) {
      for (const tableId of extractResourceParamReferences({ value: event.properties.streamArn })) {
        addEdge({
          edgeMap,
          nodeMap,
          from: tableId,
          to: nodeId,
          label: 'stream',
          semantic: 'event',
          description: `Every change to the table is sent to the target, in order.${batchSuffix}`
        });
        trigger({ from: tableId, to: nodeId, semantic: 'event', summary: 'stream' });
      }
    }

    if (event.type === 'event-bus' && event.properties?.eventBusName) {
      addEdge({
        edgeMap,
        nodeMap,
        from: event.properties.eventBusName,
        to: nodeId,
        label: 'event',
        semantic: 'event',
        description: `The bus delivers the events that match this target’s rule.${batchSuffix}`
      });
      const detailTypes = joinList(event.properties.eventPattern?.['detail-type']);
      trigger({
        from: event.properties.eventBusName,
        to: nodeId,
        semantic: 'event',
        summary: detailTypes ? `event ${detailTypes}` : 'event'
      });
    }

    if (event.type === 's3' && event.properties?.bucketArn) {
      for (const bucketId of extractResourceParamReferences({ value: event.properties.bucketArn })) {
        addEdge({
          edgeMap,
          nodeMap,
          from: bucketId,
          to: nodeId,
          label: 'trigger',
          semantic: 'event',
          description: `An upload or a deletion in the bucket starts the target, which is told which file changed.${batchSuffix}`
        });
        trigger({
          from: bucketId,
          to: nodeId,
          semantic: 'event',
          summary: typeof event.properties.s3EventType === 'string' ? event.properties.s3EventType : 'trigger'
        });
      }
    }

    if (event.type === 'schedule') {
      addScheduleEdge({ ...graph, nodeId, event, targetKind });
    }
  }
};

const EDGE_FUNCTION_HOOKS = ['onRequest', 'onResponse', 'onOriginRequest', 'onOriginResponse'] as const;

const EDGE_FUNCTION_HOOK_DESCRIPTIONS: Record<(typeof EDGE_FUNCTION_HOOKS)[number], string> = {
  onRequest: 'when the CDN receives a request, before it looks in the cache',
  onResponse: 'before the CDN returns a response to the user',
  onOriginRequest: 'when it has no cached copy, before it forwards the request to the origin',
  onOriginResponse: 'when the origin answers, before the CDN caches the response'
};

const addEdgeFunctionEdges = ({
  edgeMap,
  nodeMap,
  cdnId,
  edgeFunctions
}: GraphMaps & { cdnId: string; edgeFunctions: unknown }) => {
  for (const hook of EDGE_FUNCTION_HOOKS) {
    const functionName = read(edgeFunctions, hook);
    if (typeof functionName !== 'string') continue;
    addEdge({
      edgeMap,
      nodeMap,
      from: cdnId,
      to: functionName,
      label: hook,
      semantic: 'request',
      description: `The CDN runs this function ${EDGE_FUNCTION_HOOK_DESCRIPTIONS[hook]}.`
    });
  }
};

const addFirewallEdge = ({
  edgeMap,
  nodeMap,
  firewallName,
  protectedId
}: GraphMaps & { firewallName: unknown; protectedId: string }) => {
  if (typeof firewallName !== 'string') return;
  addEdge({
    edgeMap,
    nodeMap,
    from: firewallName,
    to: protectedId,
    label: 'protects',
    semantic: 'security',
    description: 'The firewall checks every request to this resource first and blocks the ones that match its rules.'
  });
};

const CDN_ORIGIN_FIELDS: Record<string, string> = {
  bucket: 'bucketName',
  'http-api-gateway': 'httpApiGatewayName',
  function: 'functionName',
  'application-load-balancer': 'loadBalancerName'
};

/**
 * The CloudFront distribution Stacktape puts in front of a resource whose `cdn` is enabled: users reach the CDN,
 * which forwards cache misses to the resource and to any other origin a route rewrite names.
 */
const addCdnInFront = ({
  edgeMap,
  nodeMap,
  triggers,
  owner,
  originId,
  cdn
}: GraphMaps & { owner: TopologyNode; originId: string; cdn: unknown }) => {
  if (!isCdnEnabled(cdn)) return;
  const cdnId = `${owner.id}--cdn`;
  addNode({
    nodeMap,
    node: {
      id: cdnId,
      label: `${owner.label} CDN`,
      resourceType: 'cloudfront',
      layer: 'edge',
      subnet: null,
      implicit: true,
      typeLabel: TYPE_LABELS.cloudfront
    }
  });
  addEdge({
    edgeMap,
    nodeMap,
    from: 'user',
    to: cdnId,
    label: 'HTTPS',
    semantic: 'request',
    description:
      'Users connect over HTTPS to the nearest CDN location. A cached response is served from there, without reaching your service.'
  });
  addEdge({
    edgeMap,
    nodeMap,
    from: cdnId,
    to: originId,
    semantic: 'request',
    description: 'When the CDN has no cached copy, it fetches the response from the origin and can cache it.'
  });
  for (const rewrite of listOf(read(cdn, 'routeRewrites'))) {
    const routeTo = read(rewrite, 'routeTo');
    const target = read(routeTo, 'properties', CDN_ORIGIN_FIELDS[stringOf(read(routeTo, 'type')) ?? ''] ?? '');
    const path = read(rewrite, 'path');
    if (typeof target === 'string') {
      addEdge({
        edgeMap,
        nodeMap,
        from: cdnId,
        to: target,
        label: stringOf(path),
        semantic: 'request',
        description: `Requests matching ${display(path, 'this route')} go to this origin, not to the default one.`
      });
      addTrigger({
        edgeMap,
        nodeMap,
        triggers,
        trigger: {
          from: cdnId,
          to: target,
          semantic: 'request',
          summary: display(path, 'route rewrite'),
          route: typeof path === 'string' ? { method: 'ANY', path } : undefined
        }
      });
    }
    addEdgeFunctionEdges({ edgeMap, nodeMap, triggers, cdnId, edgeFunctions: read(rewrite, 'edgeFunctions') });
  }
  addEdgeFunctionEdges({ edgeMap, nodeMap, triggers, cdnId, edgeFunctions: read(cdn, 'edgeFunctions') });
  addFirewallEdge({ edgeMap, nodeMap, triggers, firewallName: read(cdn, 'useFirewall'), protectedId: cdnId });
};

// Per-service implicit ingress created by web-service `loadBalancing`. In v4 every
// web-service provisions its own dedicated gateway / load balancer (there is no
// way to attach a web-service to an explicit ingress resource).
const WEB_SERVICE_INGRESS: Record<
  string,
  { suffix: string; labelSuffix: string; resourceType: string; subnet: SubnetType }
> = {
  'http-api-gateway': { suffix: 'gw', labelSuffix: 'GW', resourceType: 'http-api-gateway', subnet: null },
  'application-load-balancer': {
    suffix: 'alb',
    labelSuffix: 'ALB',
    resourceType: 'application-load-balancer',
    subnet: 'public'
  },
  'network-load-balancer': {
    suffix: 'nlb',
    labelSuffix: 'NLB',
    resourceType: 'network-load-balancer',
    subnet: 'public'
  }
};

/**
 * Convex is a self-hosted backend Stacktape assembles from ordinary parts (CLI `buildConvexNestedResources`): a
 * public ALB, the backend container (one task, public subnets), an optional dashboard container, a Postgres
 * database and five S3 buckets. The node named after the resource stands for the backend container.
 */
const addConvexParts = ({
  edgeMap,
  nodeMap,
  node,
  resource
}: GraphMaps & { node: TopologyNode; resource: unknown }) => {
  const props = getProps(resource);
  const albId = `${node.id}--alb`;
  const dbId = `${node.id}--db`;
  const storageId = `${node.id}--storage`;
  const dashboardId = `${node.id}--dashboard`;
  const databaseResource = {
    properties: {
      engine: read(props.database, 'engine') ?? { type: 'postgres' },
      accessibility: read(props.database, 'accessibility') ?? { accessibilityMode: 'scoping-workloads-in-vpc' }
    }
  };

  addNode({
    nodeMap,
    node: {
      id: albId,
      label: `${node.label} ALB`,
      resourceType: 'application-load-balancer',
      layer: 'ingress',
      subnet: 'public',
      implicit: true,
      typeLabel: 'Load balancer'
    }
  });
  addNode({
    nodeMap,
    node: {
      id: dbId,
      label: `${node.label} db`,
      resourceType: 'relational-database',
      layer: 'data',
      subnet: 'public',
      implicit: true,
      typeLabel: getTypeLabel({ type: 'relational-database', resource: databaseResource }),
      replicas: getReplicas({ type: 'relational-database', resource: databaseResource }),
      isPublic: isInternetReachable({ type: 'relational-database', resource: databaseResource }) || undefined,
      accessNote: getAccessNote({ type: 'relational-database', resource: databaseResource })
    }
  });
  addNode({
    nodeMap,
    node: {
      id: storageId,
      label: `${node.label} storage`,
      resourceType: 'bucket',
      layer: 'data',
      subnet: null,
      implicit: true,
      typeLabel: '5 buckets'
    }
  });

  addEdge({
    edgeMap,
    nodeMap,
    from: albId,
    to: node.id,
    semantic: 'request',
    description:
      'The load balancer passes client API calls (port 3210) and HTTP actions (port 3211) to the Convex backend.'
  });
  for (const targetId of [dbId, storageId]) {
    addEdge({
      edgeMap,
      nodeMap,
      from: node.id,
      to: targetId,
      semantic: 'dependency',
      description:
        targetId === dbId
          ? 'The backend keeps all Convex data in this Postgres database.'
          : 'The backend stores modules, files, search indexes, exports and snapshot imports in these buckets.'
    });
  }

  if (read(props.dashboard, 'enabled') !== false) {
    addNode({
      nodeMap,
      node: {
        id: dashboardId,
        label: `${node.label} dashboard`,
        resourceType: 'multi-container-workload',
        layer: 'compute',
        subnet: 'public',
        implicit: true,
        typeLabel: 'Convex dashboard'
      }
    });
    addEdge({
      edgeMap,
      nodeMap,
      from: albId,
      to: dashboardId,
      semantic: 'request',
      description: 'The load balancer serves the Convex dashboard on port 6791.'
    });
  }
};

// ── Main topology builder ──

export const buildDiagramTopology = ({
  parsedConfig,
  volumeMounts = false,
  bastionTunnels = false
}: {
  parsedConfig: StacktapeConfig | null;
  /**
   * Draw a connector from a resource to each EFS file system it mounts. Off unless a host asks: Console's Viewer
   * projection (`diagram-projection.ts`) does not carry `volumeMounts` yet, and both of its pictures must match.
   */
  volumeMounts?: boolean | undefined;
  /**
   * Draw a connector from each bastion to the data stores it is there to reach: the databases, Redis clusters and
   * search domains that are not open to the internet. Off unless a host asks (the init wizard's review), so Console's
   * picture stays as it is.
   */
  bastionTunnels?: boolean | undefined;
}): DiagramTopology | null => {
  if (!parsedConfig?.resources) return null;

  const resources: Record<string, unknown> = parsedConfig.resources;
  const nodeMap = new Map<string, TopologyNode>();
  const edgeMap = new Map<string, TopologyEdge>();
  const triggers: TopologyTrigger[] = [];
  const graph: GraphMaps = { edgeMap, nodeMap, triggers };

  const resourceEntries = Object.entries(resources).filter((entry): entry is [string, DeclaredResource] =>
    isDeclaredResource(entry[1])
  );
  const customResourceInstances = new Map<string, number>();
  for (const [, resource] of resourceEntries) {
    const definitionName = resource.type === 'custom-resource-instance' ? getProps(resource).definitionName : null;
    if (typeof definitionName === 'string') {
      customResourceInstances.set(definitionName, (customResourceInstances.get(definitionName) ?? 0) + 1);
    }
  }

  // The CLI puts VPC functions in the private subnets whenever the stack has any (`allResourcesRequiringPrivateSubnets`):
  // containers with `usePrivateSubnetsWithNAT`, AgentCore runtimes in VPC mode, or VPC functions once a NAT is set.
  const hasNat = Boolean(read(parsedConfig, 'stackConfig', 'nat'));
  const vpcFunctionsUsePrivateSubnets =
    hasNat ||
    resourceEntries.some(
      ([, resource]) =>
        (CONTAINER_SERVICES.has(resource.type) && getProps(resource).usePrivateSubnetsWithNAT) ||
        (resource.type === 'agentcore-runtime' && isAgentRuntimeInVpc({ resource, resources }))
    );

  // MongoDB Atlas accessibility is set once for the Atlas project, under `providerConfig.mongoDbAtlas`, not on each
  // cluster. Without it the CLI opens the project's access list to 0.0.0.0/0, which is the `internet` default below.
  const atlasAccessibility = read(parsedConfig, 'providerConfig', 'mongoDbAtlas', 'accessibility');
  const accessSettingsOf = ({ type, resource }: { type: string; resource: unknown }) =>
    type === 'mongo-db-atlas-cluster' ? { properties: { accessibility: atlasAccessibility } } : resource;

  // Phase 1: Create nodes for all user-defined resources
  const userNodes = resourceEntries
    .filter(([, resource]) => !HIDDEN_TYPES.has(resource.type))
    .map(([id, resource]) => {
      const type = resource.type as string;
      const instances = customResourceInstances.get(id);
      return {
        id,
        label: id,
        resourceType: type,
        layer: getLayer({ type }),
        subnet: getSubnet({ type, resource, resources, vpcFunctionsUsePrivateSubnets }),
        typeLabel:
          type === 'custom-resource-definition' && instances
            ? `Custom resource · ${instances} instance${instances === 1 ? '' : 's'}`
            : getTypeLabel({ type, resource }),
        replicas: getReplicas({ type, resource }),
        accessNote: getAccessNote({ type, resource: accessSettingsOf({ type, resource }) }),
        accessFix: getAccessFix({ type, resource: accessSettingsOf({ type, resource }) }),
        isPublic: isInternetReachable({ type, resource: accessSettingsOf({ type, resource }) }) || undefined,
        internal: isInternalLoadBalancer({ type, resource }) || undefined
      } satisfies TopologyNode;
    });

  userNodes.forEach((node) => addNode({ nodeMap, node }));

  // Phase 2: Detect public ingress
  const hasPublicIngress = userNodes.some((node) => {
    const resource = resources[node.id];
    const props = getProps(resource);
    return (
      node.resourceType === 'web-service' ||
      node.resourceType === 'convex' ||
      USER_FACING_INGRESS.has(node.resourceType) ||
      node.resourceType === 'hosting-bucket' ||
      SSR_WEBS.has(node.resourceType) ||
      (node.resourceType === 'function' && (isFunctionPubliclyReachable(resource) || isCdnEnabled(props.cdn))) ||
      (node.resourceType === 'bucket' && isCdnEnabled(props.cdn))
    );
  });

  if (hasPublicIngress) {
    addNode({
      nodeMap,
      node: {
        id: 'user',
        label: 'User',
        resourceType: 'user',
        layer: 'external',
        subnet: null,
        typeLabel: TYPE_LABELS.user
      }
    });
  }

  // Phase 3: Add the NAT if private subnets exist. `stackConfig.nat` picks managed gateways (`gateway`, one per
  // availability zone, 2 by default) or Stacktape-managed instances (`ec2`: one; `ha-ec2`: one per zone).
  const hasPrivateNodes =
    userNodes.some((node) => node.subnet === 'private') ||
    (vpcFunctionsUsePrivateSubnets &&
      userNodes.some((node) => SSR_WEBS.has(node.resourceType) && getProps(resources[node.id]).joinDefaultVpc));
  if (hasPrivateNodes) {
    const rawNat = read(parsedConfig, 'stackConfig', 'nat');
    const nat = typeof rawNat === 'string' ? { type: rawNat } : rawNat;
    const natType = stringOf(read(nat, 'type')) ?? 'gateway';
    const configuredZones = read(nat, 'availabilityZones');
    const zones = typeof configuredZones === 'number' && [1, 2, 3].includes(configuredZones) ? configuredZones : 2;
    const isInstance = natType === 'ec2' || natType === 'ha-ec2';
    const count = natType === 'ec2' ? 1 : zones;
    addNode({
      nodeMap,
      node: {
        id: 'nat-gateway',
        label: isInstance ? 'NAT instance' : 'NAT Gateway',
        resourceType: 'nat-gateway',
        layer: 'ingress',
        subnet: 'public',
        implicit: true,
        typeLabel:
          count > 1
            ? `${count} ${isInstance ? 'instances' : 'gateways'} · 1 per zone`
            : `1 ${isInstance ? 'instance' : 'gateway'}`,
        replicas: count > 1 ? { min: count, max: count } : undefined,
        accessNote:
          natType === 'ec2'
            ? 'One small NAT instance with a fixed public IP address. If it fails, nothing takes over.'
            : isInstance
              ? 'One NAT instance per availability zone, each with a fixed public IP address. If a zone fails, its traffic goes through another zone.'
              : 'One NAT gateway per availability zone (2 by default), each with a fixed public IP address.'
      }
    });
  }

  // Phase 4: Build edges
  for (const node of userNodes) {
    const resource = resources[node.id];
    const type = node.resourceType;
    const props = getProps(resource);

    // ── Web service ingress: dedicated per-service gateway / load balancer ──
    if (type === 'web-service') {
      const lbType = stringOf(read(props.loadBalancing, 'type')) || 'http-api-gateway';
      const ingress = WEB_SERVICE_INGRESS[lbType] || WEB_SERVICE_INGRESS['http-api-gateway'];
      const ingressId = `${node.id}--${ingress.suffix}`;
      addNode({
        nodeMap,
        node: {
          id: ingressId,
          label: `${node.label} ${ingress.labelSuffix}`,
          resourceType: ingress.resourceType,
          layer: 'ingress',
          subnet: ingress.subnet,
          implicit: true,
          typeLabel: getTypeLabel({ type: ingress.resourceType, resource: {} })
        }
      });
      addEdge({
        edgeMap,
        nodeMap,
        from: ingressId,
        to: node.id,
        semantic: 'request',
        description:
          lbType === 'network-load-balancer'
            ? 'The load balancer spreads TCP/TLS connections across the running containers of the service.'
            : lbType === 'application-load-balancer'
              ? 'The load balancer spreads HTTP requests across the running containers of the service.'
              : 'The gateway passes each request into the VPC over a private link (VPC Link), waits for the service’s answer and returns it to the caller.'
      });
      // `useFirewall` is valid only with an ALB, and the CLI attaches it to that ALB.
      addFirewallEdge({ ...graph, firewallName: props.useFirewall, protectedId: ingressId });
      addCdnInFront({ ...graph, owner: node, originId: ingressId, cdn: props.cdn });
    }

    // ── CDN in front of an API, load balancer, function or bucket ──
    if (
      type === 'http-api-gateway' ||
      type === 'application-load-balancer' ||
      type === 'function' ||
      type === 'bucket'
    ) {
      addCdnInFront({ ...graph, owner: node, originId: node.id, cdn: props.cdn });
    }

    if (type === 'application-load-balancer' || type === 'user-auth-pool') {
      addFirewallEdge({ ...graph, firewallName: props.useFirewall, protectedId: node.id });
    }

    // ── Private service with an internal load balancer ──
    // The default (service-connect) needs no infrastructure node; an explicit ALB choice
    // provisions a dedicated INTERNAL load balancer in the public subnets.
    if (type === 'private-service' && read(props.loadBalancing, 'type') === 'application-load-balancer') {
      const albId = `${node.id}--alb`;
      addNode({
        nodeMap,
        node: {
          id: albId,
          label: `${node.label} ALB`,
          resourceType: 'application-load-balancer',
          layer: 'ingress',
          subnet: 'public',
          implicit: true,
          internal: true,
          typeLabel: 'Internal load balancer',
          accessNote: 'An internal load balancer. Only resources inside the VPC can reach it.'
        }
      });
      addEdge({
        edgeMap,
        nodeMap,
        from: albId,
        to: node.id,
        semantic: 'request',
        description:
          'Inside the VPC, the internal load balancer spreads requests from other resources across the running containers of the service.'
      });
    }

    // ── SSR webs: decompose into CDN entry → server function + assets bucket ──
    // An SSR web bundles CloudFront, a server Lambda and an assets bucket; showing the
    // internals makes the actual request flow (edge → origin) visible.
    if (SSR_WEBS.has(type)) {
      addEdge({
        edgeMap,
        nodeMap,
        from: 'user',
        to: node.id,
        label: 'HTTPS',
        semantic: 'request',
        description:
          'Users connect over HTTPS to the nearest CDN location. Cached pages and files are served from there, without reaching the origin.'
      });

      const serverId = `${node.id}--server`;
      addNode({
        nodeMap,
        node: {
          id: serverId,
          label: `${node.label} server`,
          resourceType: 'function',
          layer: 'compute',
          subnet: props.joinDefaultVpc ? (vpcFunctionsUsePrivateSubnets ? 'private' : 'public') : null,
          implicit: true,
          typeLabel: 'SSR function'
        }
      });
      if (nodeMap.get(serverId)?.subnet === 'private') {
        addEdge({
          edgeMap,
          nodeMap,
          from: serverId,
          to: 'nat-gateway',
          label: 'outbound',
          semantic: 'egress',
          description:
            'Outgoing only. Resources in private subnets reach the internet through the NAT gateway, and nothing outside can connect to them.'
        });
      }
      addEdge({
        edgeMap,
        nodeMap,
        from: node.id,
        to: serverId,
        label: 'SSR',
        semantic: 'request',
        description:
          'For pages built on request, API routes and anything not cached, the CDN calls the server function and can cache its answer.'
      });

      const assetsId = `${node.id}--assets`;
      addNode({
        nodeMap,
        node: {
          id: assetsId,
          label: `${node.label} assets`,
          resourceType: 'bucket',
          layer: 'data',
          subnet: null,
          implicit: true,
          typeLabel: 'Static assets'
        }
      });
      addEdge({
        edgeMap,
        nodeMap,
        from: node.id,
        to: assetsId,
        label: 'static',
        semantic: 'request',
        description:
          'Static files (JS, CSS, images) are fetched from the bucket on the first request and then cached at the CDN.'
      });
      // The CLI hands `useFirewall` to the distribution it builds for the site.
      addFirewallEdge({ ...graph, firewallName: props.useFirewall, protectedId: node.id });
    }

    // ── Hosting buckets ──
    if (type === 'hosting-bucket') {
      addEdge({
        edgeMap,
        nodeMap,
        from: 'user',
        to: node.id,
        label: 'HTTPS',
        semantic: 'request',
        description:
          'Users are served from the nearest CDN location. The files come from the bucket and are cached at the CDN.'
      });
      // The hosting bucket is its own CDN, so its edge functions and firewall attach to it directly.
      addEdgeFunctionEdges({ ...graph, cdnId: node.id, edgeFunctions: props.edgeFunctions });
      addFirewallEdge({ ...graph, firewallName: props.useFirewall, protectedId: node.id });
    }

    // ── Function / durable workflow / batch-job events ──
    if (type === 'function' || type === 'durable-workflow' || type === 'batch-job') {
      addEventEdges({
        ...graph,
        nodeId: node.id,
        events: getField(resource, 'events'),
        // Batch jobs are started, not answered; a function's request edge needs no label.
        requestLabel: type === 'batch-job' ? 'start' : undefined,
        targetKind: type === 'batch-job' ? 'batch-job' : 'function'
      });
    }

    // ── Function URL ──
    if (type === 'function' && read(getField(resource, 'url'), 'enabled')) {
      addEdge({
        edgeMap,
        nodeMap,
        from: 'user',
        to: node.id,
        label: 'Function URL',
        semantic: 'request',
        description: 'A public HTTPS address that calls the function directly and returns its answer.'
      });
      addTrigger({
        ...graph,
        trigger: { from: 'user', to: node.id, semantic: 'request', summary: 'Function URL' }
      });
    }

    // ── AppSync: sign-in through a user pool ──
    const userAuthPoolName = stringOf(read(props.authentication, 'properties', 'userAuthPoolName'));
    if (type === 'appsync-api' && read(props.authentication, 'type') === 'user-auth-pool' && userAuthPoolName) {
      addEdge({
        edgeMap,
        nodeMap,
        from: node.id,
        to: userAuthPoolName,
        label: 'JWT auth',
        semantic: 'security',
        description:
          'AppSync accepts only GraphQL requests with a valid token from this user pool and rejects the rest.'
      });
    }

    // ── AgentCore: the runtime's tools and memory, the gateway's Lambda tools ──
    if (type === 'agentcore-runtime') {
      for (const [field, verb] of [
        ['useMemory', 'stores and recalls conversation memory in'],
        ['useGateway', 'calls MCP tools through'],
        ['useBrowser', 'browses the web through'],
        ['useCodeInterpreter', 'runs generated code in']
      ] as const) {
        const target = props[field];
        if (typeof target !== 'string') continue;
        addEdge({
          edgeMap,
          nodeMap,
          from: node.id,
          to: target,
          semantic: 'dependency',
          description: `The agent ${verb} this resource. Stacktape grants the permission and passes the agent its ID.`
        });
      }
    }
    if (type === 'agentcore-gateway') {
      for (const tool of Array.isArray(props.tools) ? props.tools : []) {
        if (typeof tool?.function !== 'string') continue;
        addEdge({
          edgeMap,
          nodeMap,
          from: node.id,
          to: tool.function,
          label: tool.name !== tool.function ? tool.name : undefined,
          semantic: 'request',
          description: 'When an agent calls this tool, the gateway runs the function and returns its result.'
        });
        addTrigger({
          ...graph,
          trigger: {
            from: node.id,
            to: tool.function,
            semantic: 'request',
            summary: `tool ${typeof tool.name === 'string' ? tool.name : tool.function}`
          }
        });
      }
    }

    if (type === 'convex') {
      addConvexParts({ ...graph, node, resource });
    }

    // ── connectTo (permission/dependency edges) ──
    // For SSR webs, the thing that actually talks to the targets is the server Lambda.
    const dependencySourceId = SSR_WEBS.has(type) ? `${node.id}--server` : node.id;
    for (const targetId of getConnectToNames(resource)) {
      addEdge({
        edgeMap,
        nodeMap,
        from: dependencySourceId,
        to: targetId,
        semantic: 'dependency',
        description:
          'connectTo: Stacktape grants the permissions this needs, passes the connection details as environment variables, and opens network access where the target requires it.'
      });
    }

    for (const targetId of extractResourceParamReferences({ value: resource })) {
      if (targetId !== node.id) {
        addEdge({
          edgeMap,
          nodeMap,
          from: dependencySourceId,
          to: targetId,
          semantic: 'dependency',
          description: 'Uses a value of this resource, such as its URL or name, filled in at deploy time.'
        });
      }
    }

    // ── EFS volume mounts (a service's, a function's, or a container's of a workload) ──
    for (const mount of volumeMounts ? getEfsMounts(resource) : []) {
      addEdge({
        edgeMap,
        nodeMap,
        from: node.id,
        to: mount.filesystem,
        semantic: 'dependency',
        description: `Mounts this file system${mount.path ? ` at ${mount.path}` : ''}: files written there outlive deploys and restarts.`
      });
    }

    // ── Container events (multi-container-workload) ──
    const containers = getField(resource, 'containers');
    if (containers) {
      for (const container of Object.values(containers)) {
        addEventEdges({ ...graph, nodeId: node.id, events: read(container, 'events'), targetKind: 'container' });
      }
    }

    // ── NAT egress for private subnet resources ──
    if (node.subnet === 'private') {
      addEdge({
        edgeMap,
        nodeMap,
        from: node.id,
        to: 'nat-gateway',
        label: 'outbound',
        semantic: 'egress',
        description:
          'Outgoing only. Resources in private subnets reach the internet through the NAT gateway, and nothing outside can connect to them.'
      });
    }
  }

  // Phase 5: Connect the user to every ingress node that serves traffic and is not
  // already fronted by a CDN.
  if (hasPublicIngress) {
    const edges = Array.from(edgeMap.values());
    const ingressNodes = Array.from(nodeMap.values()).filter((node) => USER_FACING_INGRESS.has(node.resourceType));

    for (const ingressNode of ingressNodes) {
      // Internal load balancers are unreachable from the internet — never draw a user edge.
      if (ingressNode.internal) continue;

      const servesRequests = edges.some(
        (edge) => edge.from === ingressNode.id && edge.semantic === 'request' && edge.to !== 'user'
      );
      if (!servesRequests) continue;

      const frontedByCdn = edges.some(
        (edge) => edge.to === ingressNode.id && nodeMap.get(edge.from)?.resourceType === 'cloudfront'
      );
      if (frontedByCdn) continue;

      const isNlb = ingressNode.resourceType === 'network-load-balancer';
      const isWebSocket = ingressNode.resourceType === 'websocket-api-gateway';
      addEdge({
        edgeMap,
        nodeMap,
        from: 'user',
        to: ingressNode.id,
        label: isNlb ? 'TCP/TLS' : isWebSocket ? 'WSS' : 'HTTPS',
        semantic: 'request',
        description: isNlb
          ? 'Users open TCP/TLS connections to this public address.'
          : isWebSocket
            ? 'Clients open a long-lived WebSocket connection. Either side can send a message at any time.'
            : 'Users call this public HTTPS address and wait for each answer.'
      });
    }
  }

  // Phase 5b: What a bastion is for, when the host asks: the private data stores you reach through it from your machine.
  if (bastionTunnels) {
    const bastions = userNodes.filter((node) => node.resourceType === 'bastion');
    const privateStores = userNodes.filter((node) => TUNNEL_TARGET_TYPES.has(node.resourceType) && !node.isPublic);
    for (const bastion of bastions) {
      for (const store of privateStores) {
        addEdge({
          edgeMap,
          nodeMap,
          from: bastion.id,
          to: store.id,
          semantic: 'dependency',
          description:
            'Your machine and your migrations connect to this private data store through an SSH tunnel to the bastion.'
        });
      }
    }
  }

  // Phase 6: Declared triggers the diagram cannot draw. Grouping tells functions apart by them, and the panel lists them.
  for (const node of userNodes) {
    if (
      node.resourceType !== 'function' &&
      node.resourceType !== 'durable-workflow' &&
      node.resourceType !== 'batch-job'
    ) {
      continue;
    }
    const events = getField(resources[node.id], 'events');
    const undrawn = (Array.isArray(events) ? events : [])
      .map(describeDeclaredTrigger)
      .filter(({ sourceId }) => !sourceId || !nodeMap.has(sourceId))
      .map(({ key, name, type, text }) => ({ key, name, type, text: `${text} (not drawn)` }));
    if (undrawn.length > 0) nodeMap.set(node.id, { ...node, undrawnTriggers: undrawn });
  }

  // Phase 7: Finalize
  const nodes = Array.from(nodeMap.values());
  const edges = Array.from(edgeMap.values());
  const hasVpc = nodes.some((node) => node.subnet !== null);

  return { nodes, edges, triggers, hasVpc, hasPublicIngress };
};
