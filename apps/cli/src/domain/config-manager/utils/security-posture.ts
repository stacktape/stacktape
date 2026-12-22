import type {
  SecurityExposureEntry,
  SecurityFindingSeverity,
  SecurityReportFinding,
  SecurityResourceSizes,
  SecurityRuleId
} from '@stacktape/console-api/security';
import type { StpApplicationLoadBalancer } from '@domain-services/config-manager/resolved-types/application-load-balancers';
import type { StpBucket } from '@domain-services/config-manager/resolved-types/buckets';
import type { StpContainerWorkload } from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import type { StpDynamoTable } from '@domain-services/config-manager/resolved-types/dynamo-db-tables';
import type { StpEfsFilesystem } from '@domain-services/config-manager/resolved-types/efs-filesystem';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { StpOpenSearchDomain } from '@domain-services/config-manager/resolved-types/open-search';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import type { StpSqsQueue } from '@domain-services/config-manager/resolved-types/sqs-queues';
import type { StackContext } from '@domain-services/stack-context';
import { getSecurityRule, SECURITY_RULES, SECURITY_SEVERITY_RANK } from '@stacktape/console-api/security';
import { classifyStage, type StageClassification, type StageType } from '@stacktape/console-api/stages';
import type { StacktapeConfig } from '@stacktape/config';
import type { SecurityScanningConfig } from '@stacktape/config/shared';
import type { ResolvedIamRoleStatement } from '@domain-services/config-manager/resolved-types/shared';
import type { ConfigManager } from '../index';
import type { SecurityScanningAccount } from '../context';
import { getDeadLetterQueueNames } from './sqs-queues';

/**
 * Security posture: what the resolved configuration says about how exposed and how recoverable this stack is.
 *
 * Every rule here reads the same resolved resources the guardrails read, but reports every violation instead of
 * stopping at the first one, and never throws. The CLI prints the findings and, after a successful deployment,
 * reports them to the Console. Secret detection is the one rule that reads the raw configuration: after directive
 * resolution a `$Secret()` reference and a pasted credential look the same.
 *
 * The rules always evaluate the configuration as if it ran in production. A non-production stage then reports the
 * same findings at the rule's non-production severity, without the production-only rules; those are kept apart so
 * the developer still sees what to fix before the configuration reaches production.
 */

/** A finding at the severity it has in this stage. `productionSeverity` is set when production rates it higher. */
export type StageSecurityFinding = SecurityReportFinding & { productionSeverity?: SecurityFindingSeverity };

export type StagePurpose = {
  name: string;
  purpose: StageType;
  /**
   * `stackConfig.stageType` when the configuration declares it, then the type chosen when the stage was created in
   * the Stacktape Console, otherwise the stage name.
   */
  decidedBy: 'stackConfig.stageType' | 'stacktape-console' | 'stage-name';
};

export type SecurityPostureAssessment = {
  stage: StagePurpose;
  /** What this stage reports, to the developer and to the Console. */
  findings: StageSecurityFinding[];
  /** Non-production stages only: findings of the production-only rules, which this stage does not report. */
  productionOnlyFindings: SecurityReportFinding[];
  exposure: SecurityExposureEntry[];
  resourceSizes: SecurityResourceSizes;
};

type RuleContext = {
  configManager: ConfigManager;
  rawConfig: StacktapeConfig | null | undefined;
  stackContext: StackContext;
};

type FindingParams = {
  resourceName?: string;
  resourceType?: string;
  message: string;
  remediation: string;
  severity?: SecurityFindingSeverity;
  /** Distinguishes several findings of one rule on one resource, for example two IAM statements. */
  fingerprintSuffix?: string;
  details?: Record<string, unknown>;
};

const createFinding = (ruleId: SecurityRuleId, params: FindingParams): SecurityReportFinding => {
  const rule = SECURITY_RULES[ruleId];
  return {
    kind: rule.kind,
    ruleId,
    fingerprint: [ruleId, params.resourceName ?? 'stack', params.fingerprintSuffix].filter(Boolean).join(':'),
    severity: params.severity ?? rule.defaultSeverity,
    title: rule.title,
    message: params.message,
    remediation: params.remediation,
    ...(params.resourceName ? { resourceName: params.resourceName } : {}),
    ...(params.resourceType ? { resourceType: params.resourceType } : {}),
    ...(params.details ? { details: params.details } : {})
  };
};

type NamedResource = { name: string; type?: string; nameChain?: string[]; configParentResourceType?: string };
/**
 * The type the developer wrote. A web, private or worker service creates a container workload and a load balancer
 * under its own name, so a finding on one of them names the service and its type, which is where the fix goes.
 */
const resourceTypeOf = (resource: NamedResource, fallback: string) =>
  resource.configParentResourceType && resource.nameChain?.[0] === resource.name
    ? resource.configParentResourceType
    : (resource.type ?? fallback);

/**
 * The resource as the developer wrote it. A database that a `convex` resource creates is named after the Convex
 * resource, which holds its settings, instead of the generated `<name>Database`.
 */
const configResourceOf = (resource: NamedResource, fallback: string) =>
  resource.configParentResourceType === 'convex' && resource.nameChain?.[0]
    ? { name: resource.nameChain[0], type: 'convex' }
    : { name: resource.name, type: resourceTypeOf(resource, fallback) };

const databaseRules = ({ configManager }: RuleContext): SecurityReportFinding[] => {
  const findings: SecurityReportFinding[] = [];
  for (const db of configManager.databases as (StpRelationalDatabase & NamedResource)[]) {
    const { name, type } = configResourceOf(db, 'relational-database');
    const mode = db.accessibility?.accessibilityMode || 'internet';
    if (mode === 'internet') {
      findings.push(
        createFinding('database-reachable-from-internet', {
          resourceName: name,
          resourceType: type,
          message: `Database \`${name}\` uses accessibility mode \`internet\`, so any address on the internet can open a connection to it.`,
          remediation: `Set \`accessibility.accessibilityMode\` on \`${name}\` to \`scoping-workloads-in-vpc\` (or \`vpc\`) and connect your workloads through \`connectTo\`.`
        })
      );
    }
    if (!db.deletionProtection) {
      findings.push(
        createFinding('database-deletion-protection-disabled', {
          resourceName: name,
          resourceType: type,
          message: `Production database \`${name}\` can be deleted without a second confirmation.`,
          remediation: `Set \`deletionProtection: true\` on \`${name}\`.`
        })
      );
    }
    if (db.automatedBackupRetentionDays === 0) {
      findings.push(
        createFinding('database-backups-disabled', {
          resourceName: name,
          resourceType: type,
          message: `Production database \`${name}\` disables automated backups (\`automatedBackupRetentionDays: 0\`).`,
          remediation: `Set \`automatedBackupRetentionDays\` on \`${name}\` to at least \`7\`.`
        })
      );
    }
  }
  for (const domain of configManager.openSearchDomains as (StpOpenSearchDomain & NamedResource)[]) {
    const mode = domain.accessibility?.accessibilityMode || 'internet';
    if (mode === 'internet') {
      findings.push(
        createFinding('database-reachable-from-internet', {
          resourceName: domain.name,
          resourceType: resourceTypeOf(domain, 'open-search-domain'),
          message: `OpenSearch domain \`${domain.name}\` uses accessibility mode \`internet\`, so any address on the internet can reach it.`,
          remediation: `Set \`accessibility.accessibilityMode\` on \`${domain.name}\` to \`scoping-workloads-in-vpc\` (or \`vpc\`).`
        })
      );
    }
  }
  for (const db of configManager.dsqlDatabases as ({ deletionProtection?: boolean } & NamedResource)[]) {
    if (!db.deletionProtection) {
      findings.push(
        createFinding('database-deletion-protection-disabled', {
          resourceName: db.name,
          resourceType: resourceTypeOf(db, 'dsql-database'),
          message: `Production Aurora DSQL database \`${db.name}\` can be deleted without a second confirmation.`,
          remediation: `Set \`deletionProtection: true\` on \`${db.name}\`.`
        })
      );
    }
  }
  for (const table of configManager.dynamoDbTables as (StpDynamoTable & NamedResource)[]) {
    if (!table.enablePointInTimeRecovery) {
      findings.push(
        createFinding('database-backups-disabled', {
          resourceName: table.name,
          resourceType: resourceTypeOf(table, 'dynamo-db-table'),
          message: `Production DynamoDB table \`${table.name}\` has no point-in-time recovery, so a bad write cannot be undone.`,
          remediation: `Set \`enablePointInTimeRecovery: true\` on \`${table.name}\`.`
        })
      );
    }
  }
  for (const filesystem of configManager.efsFilesystems as (StpEfsFilesystem & NamedResource)[]) {
    if (!filesystem.backupEnabled) {
      findings.push(
        createFinding('database-backups-disabled', {
          resourceName: filesystem.name,
          resourceType: resourceTypeOf(filesystem, 'efs-filesystem'),
          message: `Production EFS filesystem \`${filesystem.name}\` is not backed up.`,
          remediation: `Set \`backupEnabled: true\` on \`${filesystem.name}\`.`
        })
      );
    }
  }
  return findings;
};

/** A load balancer the internet can reach: not the internal ones private services get, nor the fixed Convex one. */
const isInternetFacingLoadBalancer = (
  alb: StpApplicationLoadBalancer & { configParentResourceType?: string; interface?: string }
) => alb.interface !== 'internal' && alb.configParentResourceType !== 'convex';

const loadBalancerRules = ({ configManager }: RuleContext): SecurityReportFinding[] => {
  const findings: SecurityReportFinding[] = [];
  // An internal load balancer has no internet traffic for a firewall to filter, so it is not a finding here even
  // though the `require-waf` guardrail still counts it.
  const configurable = (
    configManager.allApplicationLoadBalancers as (StpApplicationLoadBalancer & {
      configParentResourceType?: string;
    } & NamedResource)[]
  ).filter(isInternetFacingLoadBalancer);
  for (const alb of configurable) {
    if (!alb.useFirewall) {
      findings.push(
        createFinding('load-balancer-without-firewall', {
          resourceName: alb.name,
          resourceType: resourceTypeOf(alb, 'application-load-balancer'),
          message: `Application load balancer \`${alb.name}\` accepts requests from the internet without a web application firewall.`,
          remediation: `Add a \`web-app-firewall\` resource and reference it with \`useFirewall\` on \`${alb.name}\`.`
        })
      );
    }
  }
  return findings;
};

const bucketRules = ({ configManager }: RuleContext): SecurityReportFinding[] => {
  const findings: SecurityReportFinding[] = [];
  for (const bucket of configManager.buckets as (StpBucket & NamedResource)[]) {
    const mode = bucket.accessibility?.accessibilityMode;
    if (mode !== 'public-read' && mode !== 'public-read-write') continue;
    const writable = mode === 'public-read-write';
    findings.push(
      createFinding('bucket-publicly-accessible', {
        resourceName: bucket.name,
        resourceType: resourceTypeOf(bucket, 'bucket'),
        severity: writable ? 'HIGH' : 'MEDIUM',
        message: writable
          ? `Bucket \`${bucket.name}\` lets anyone on the internet read and write its objects (\`public-read-write\`).`
          : `Bucket \`${bucket.name}\` lets anyone on the internet read its objects (\`public-read\`).`,
        remediation: `Set \`accessibility.accessibilityMode\` on \`${bucket.name}\` to \`private\`, or use a \`hosting-bucket\` for files that are meant to be public.`,
        details: { accessibilityMode: mode }
      })
    );
  }
  return findings;
};

/**
 * A statement's identity is what it says, not where it sits in the list: inserting another statement above it must
 * not turn an old, possibly ignored finding into a new one. A short FNV-1a digest of the normalized statement.
 */
const statementIdentity = (statement: ResolvedIamRoleStatement) => {
  const list = (value: unknown) =>
    Array.isArray(value) ? value.map(String).toSorted() : value === undefined ? [] : [String(value)];
  // Object keys and value lists are sorted, so writing the same condition in another order changes nothing.
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value))
      return value.map(canonical).toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([key, child]) => [key, canonical(child)])
      );
    }
    return value ?? null;
  };
  const normalized = JSON.stringify({
    effect: statement.Effect || 'Allow',
    actions: list(statement.Action),
    resources: list(statement.Resource),
    condition: canonical((statement as { Condition?: unknown }).Condition)
  });
  let hash = 0x811c9dc5;
  for (let index = 0; index < normalized.length; index++) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

type WorkloadWithRole = NamedResource & { iamRoleStatements?: ResolvedIamRoleStatement[] };
const iamRules = ({ configManager }: RuleContext): SecurityReportFinding[] => {
  const findings: SecurityReportFinding[] = [];
  const workloads = [
    ...(configManager.functions as (StpLambdaFunction & NamedResource)[]).map((fn) => ({
      ...fn,
      type: resourceTypeOf(fn, 'function')
    })),
    ...(configManager.edgeLambdaFunctions as WorkloadWithRole[]).map((fn) => ({
      ...fn,
      type: resourceTypeOf(fn, 'edge-lambda-function')
    })),
    ...(configManager.allContainerWorkloads as WorkloadWithRole[]).map((workload) => ({
      ...workload,
      type: resourceTypeOf(workload, 'multi-container-workload')
    })),
    ...(configManager.batchJobs as WorkloadWithRole[]).map((job) => ({
      ...job,
      type: resourceTypeOf(job, 'batch-job')
    })),
    // Server-side rendered webs run on a function with its own role, and these resources take statements too.
    ...(
      [
        ...configManager.nextjsWebs,
        ...configManager.astroWebs,
        ...configManager.nuxtWebs,
        ...configManager.sveltekitWebs,
        ...configManager.solidstartWebs,
        ...configManager.tanstackWebs,
        ...configManager.remixWebs
      ] as WorkloadWithRole[]
    ).map((web) => ({ ...web, type: resourceTypeOf(web, 'ssr-web') })),
    ...(configManager.deploymentScripts as WorkloadWithRole[]).map((script) => ({
      ...script,
      type: resourceTypeOf(script, 'deployment-script')
    })),
    ...(configManager.customResourceDefinitions as WorkloadWithRole[]).map((definition) => ({
      ...definition,
      type: resourceTypeOf(definition, 'custom-resource-definition')
    })),
    ...(configManager.agentCoreRuntimes as WorkloadWithRole[]).map((runtime) => ({
      ...runtime,
      type: resourceTypeOf(runtime, 'agentcore-runtime')
    }))
  ] as WorkloadWithRole[];
  for (const workload of workloads) {
    (workload.iamRoleStatements || []).forEach((statement, index) => {
      if (statement.Effect && statement.Effect !== 'Allow') return;
      const actions = statement.Action || [];
      const resources = statement.Resource || [];
      // An intrinsic in place of the list names one resource, never every resource.
      const onEveryResource =
        typeof resources === 'string' || Array.isArray(resources) ? resources.includes('*') : false;
      const suffix = `statement-${statementIdentity(statement)}`;
      if (actions.includes('*')) {
        findings.push(
          createFinding('iam-statement-allows-any-action', {
            resourceName: workload.name,
            resourceType: workload.type,
            fingerprintSuffix: suffix,
            message: `\`${workload.name}\` has an IAM role statement with \`Action: "*"\`, which allows every AWS action${onEveryResource ? ' on every resource' : ''}.`,
            remediation: `List the specific actions \`${workload.name}\` needs in \`iamRoleStatements\`, or use \`connectTo\` to let Stacktape grant the minimal permissions.`,
            details: { statementIndex: index }
          })
        );
        return;
      }
      const wildcardServiceActions = actions.filter((action) => /^[a-z0-9-]+:\*$/i.test(action));
      if (wildcardServiceActions.length && onEveryResource) {
        findings.push(
          createFinding('iam-statement-wildcard-service-on-any-resource', {
            resourceName: workload.name,
            resourceType: workload.type,
            fingerprintSuffix: suffix,
            message: `\`${workload.name}\` has an IAM role statement allowing ${wildcardServiceActions.map((action) => `\`${action}\``).join(', ')} on every resource (\`Resource: "*"\`).`,
            remediation: `Narrow the statement on \`${workload.name}\` to the actions it uses and to the ARNs of the resources it touches.`,
            details: { statementIndex: index, actions: wildcardServiceActions }
          })
        );
      }
    });
  }
  return findings;
};

const resilienceRules = ({ configManager }: RuleContext): SecurityReportFinding[] => {
  const findings: SecurityReportFinding[] = [];
  if (!configManager.deploymentConfig.terminationProtection) {
    findings.push(
      createFinding('stack-termination-protection-disabled', {
        message: 'The production stack can be deleted in one step, with every resource in it.',
        remediation: 'Set `deploymentConfig.terminationProtection` to `true`.'
      })
    );
  }
  const workloads = (
    configManager.allContainerWorkloads as ({
      configParentResourceType?: string;
      scaling: { minInstances: number };
    } & NamedResource)[]
  ).filter(({ configParentResourceType }) => configParentResourceType !== 'convex');
  for (const workload of workloads) {
    if (workload.scaling.minInstances < 2) {
      findings.push(
        createFinding('container-single-instance-in-production', {
          resourceName: workload.name,
          resourceType: resourceTypeOf(workload, 'multi-container-workload'),
          message: `Production container service \`${workload.name}\` runs \`${workload.scaling.minInstances}\` instance, so one failure or one deployment interrupts it.`,
          remediation: `Set \`scaling.minInstances\` on \`${workload.name}\` to at least \`2\`.`
        })
      );
    }
  }
  const deadLetterQueues = getDeadLetterQueueNames(configManager.sqsQueues as StpSqsQueue[]);
  for (const queue of configManager.sqsQueues as (StpSqsQueue & NamedResource)[]) {
    if (!queue.redrivePolicy && !deadLetterQueues.has(queue.name)) {
      findings.push(
        createFinding('queue-without-dead-letter-queue', {
          resourceName: queue.name,
          resourceType: resourceTypeOf(queue, 'sqs-queue'),
          message: `Queue \`${queue.name}\` drops messages that keep failing once they expire, without keeping a copy.`,
          remediation: `Configure \`redrivePolicy\` on \`${queue.name}\` with a dead-letter queue.`
        })
      );
    }
  }
  return findings;
};

// ── Secret detection over the raw configuration ──

/**
 * A directive such as `$Secret('name')` or `$SsmParam('name')` is a reference, never a value. Directives are cut out
 * of a setting before it is examined, so `postgres://app:$Secret('pw')@host` is clean while a literal password next
 * to a `$ResourceParam('db', 'host')` is still found.
 */
const DIRECTIVE_PATTERN = /\$[A-Z][A-Za-z]*\([^()]*\)/g;
const SECRET_LIKE_NAME =
  /(secret|token|passw(or)?d|pwd|api[_-]?key|private[_-]?key|access[_-]?key|credential|auth[_-]?key|signing[_-]?key|client[_-]?secret)/i;
const PLACEHOLDER_VALUE =
  /(^<.*>$|\$\{|^your[-_ ]|change[-_ ]?me|replace[-_ ]?me|placeholder|example|dummy|xxxx|todo|^test$|^none$|^null$|^undefined$|^\*+$)/i;

const KNOWN_SECRET_PATTERNS: Array<{ id: string; test: (value: string) => boolean }> = [
  { id: 'aws-access-key-id', test: (value) => /\b(AKIA|ASIA)[0-9A-Z]{16}\b/.test(value) },
  { id: 'private-key', test: (value) => /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value) },
  { id: 'github-token', test: (value) => /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b/.test(value) },
  { id: 'stripe-key', test: (value) => /\b[sr]k_(live|test)_[A-Za-z0-9]{16,}\b/.test(value) },
  { id: 'slack-token', test: (value) => /\bxox[baprs]-[A-Za-z0-9-]{10,}/.test(value) },
  { id: 'google-api-key', test: (value) => /\bAIza[0-9A-Za-z_-]{35}\b/.test(value) },
  { id: 'stacktape-api-key', test: (value) => /\bstp_(live|job)[._][A-Za-z0-9_.-]{10,}/.test(value) },
  { id: 'jwt', test: (value) => /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(value) },
  // A connection string that carries a password in its authority part, before the host.
  { id: 'connection-string-with-password', test: (value) => /^[a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:[^@/\s]+@/i.test(value) }
];

const shannonEntropy = (value: string) => {
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) || 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
};

/** Which pattern a plain environment value matches, or null when it looks like ordinary configuration. */
export const detectSecretLikeValue = ({ name, value }: { name: string; value: unknown }): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.replaceAll(DIRECTIVE_PATTERN, '').trim();
  if (!trimmed) return null;
  const known = KNOWN_SECRET_PATTERNS.find(({ test }) => test(trimmed));
  if (known) return known.id;
  if (!SECRET_LIKE_NAME.test(name)) return null;
  if (trimmed.length < 16 || /\s/.test(trimmed) || PLACEHOLDER_VALUE.test(trimmed)) return null;
  // A generic credential is long and random; a named-but-innocent value such as `TOKEN_TTL=3600s` is neither.
  if (!/\d/.test(trimmed) || !/[A-Za-z]/.test(trimmed) || shannonEntropy(trimmed) < 3.2) return null;
  return 'high-entropy-value-in-secret-like-variable';
};

type EnvironmentEntry = { name: string; value: unknown };

const environmentEntriesOf = (environment: unknown): EnvironmentEntry[] => {
  if (Array.isArray(environment)) {
    return environment.filter(
      (entry): entry is EnvironmentEntry => !!entry && typeof entry === 'object' && typeof entry.name === 'string'
    );
  }
  if (environment && typeof environment === 'object') {
    return Object.entries(environment as Record<string, unknown>).map(([name, value]) => ({ name, value }));
  }
  return [];
};

/**
 * Walks one resource's raw properties for `environment` blocks. Containers of a multi-container workload nest
 * theirs, so the path is kept to name the exact spot in the finding.
 */
const collectEnvironmentBlocks = (
  value: unknown,
  path: string[],
  onBlock: (path: string[], entries: EnvironmentEntry[]) => void,
  depth = 0
) => {
  if (!value || typeof value !== 'object' || depth > 8) return;
  if (Array.isArray(value)) {
    // A named list item (a container, for example) is addressed by its name, so the finding keeps its identity
    // when another item is inserted before it.
    value.forEach((item, index) => {
      const name = item && typeof item === 'object' && typeof item.name === 'string' ? item.name : String(index);
      collectEnvironmentBlocks(item, [...path, name], onBlock, depth + 1);
    });
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'environment') onBlock([...path, key], environmentEntriesOf(child));
    else collectEnvironmentBlocks(child, [...path, key], onBlock, depth + 1);
  }
};

const secretRules = ({ rawConfig }: RuleContext): SecurityReportFinding[] => {
  const findings: SecurityReportFinding[] = [];
  const resources = (rawConfig?.resources || {}) as Record<string, { type?: string; properties?: unknown }>;
  for (const [resourceName, resource] of Object.entries(resources)) {
    collectEnvironmentBlocks(resource?.properties, [], (path, entries) => {
      for (const { name, value } of entries) {
        const pattern = detectSecretLikeValue({ name, value });
        if (!pattern) continue;
        const location = path.length > 1 ? ` (\`${path.join('.')}\`)` : '';
        // The message deliberately never includes the value: the finding travels to the Console and into logs.
        findings.push(
          createFinding('secret-in-environment-variable', {
            resourceName,
            resourceType: resource?.type,
            fingerprintSuffix: `${path.join('.')}.${name}`,
            message: `Environment variable \`${name}\` on \`${resourceName}\`${location} holds a value that looks like a credential (${pattern.replaceAll('-', ' ')}).`,
            remediation: `Store the value with \`stacktape secret set\`, reference it as \`$Secret('...')\`, remove it from the configuration, and rotate the credential: a value committed to Git stays valid until it is revoked.`,
            details: { pattern, variableName: name, path }
          })
        );
      }
    });
  }
  return findings;
};

// ── Exposure: what the internet can reach ──

const exposureEntries = ({ configManager }: RuleContext): SecurityExposureEntry[] => {
  const entries: SecurityExposureEntry[] = [];
  type Endpoint = NamedResource & { useFirewall?: string };
  const publicEndpoint = (resource: Endpoint, fallbackType: string, firewallCapable = true) =>
    entries.push({
      kind: 'public-endpoint',
      resourceName: resource.name,
      resourceType: resourceTypeOf(resource, fallbackType),
      accessibility: 'internet',
      ...(firewallCapable ? { protectedByFirewall: Boolean(resource.useFirewall) } : {})
    });
  for (const service of configManager.webServices as Endpoint[]) publicEndpoint(service, 'web-service');
  for (const alb of configManager.applicationLoadBalancers as (Endpoint & { interface?: string })[]) {
    if (alb.interface !== 'internal') publicEndpoint(alb, 'application-load-balancer');
  }
  for (const gateway of configManager.httpApiGateways as Endpoint[]) publicEndpoint(gateway, 'http-api-gateway', false);
  for (const bucket of configManager.hostingBuckets as Endpoint[]) publicEndpoint(bucket, 'hosting-bucket');
  for (const web of [
    ...configManager.nextjsWebs,
    ...configManager.astroWebs,
    ...configManager.nuxtWebs,
    ...configManager.sveltekitWebs,
    ...configManager.solidstartWebs,
    ...configManager.tanstackWebs,
    ...configManager.remixWebs
  ] as Endpoint[]) {
    publicEndpoint(web, 'ssr-web');
  }
  for (const db of configManager.databases as (StpRelationalDatabase & NamedResource)[]) {
    entries.push({
      kind: 'database',
      resourceName: db.name,
      resourceType: resourceTypeOf(db, 'relational-database'),
      accessibility: db.accessibility?.accessibilityMode || 'internet'
    });
  }
  for (const domain of configManager.openSearchDomains as (StpOpenSearchDomain & NamedResource)[]) {
    entries.push({
      kind: 'database',
      resourceName: domain.name,
      resourceType: resourceTypeOf(domain, 'open-search-domain'),
      accessibility: domain.accessibility?.accessibilityMode || 'internet'
    });
  }
  for (const bucket of configManager.buckets as (StpBucket & NamedResource)[]) {
    const mode = bucket.accessibility?.accessibilityMode || 'private';
    if (mode === 'private') continue;
    entries.push({
      kind: 'bucket',
      resourceName: bucket.name,
      resourceType: resourceTypeOf(bucket, 'bucket'),
      accessibility: mode
    });
  }
  return entries;
};

// ── Resource sizes: what a limit guardrail would compare with its limit ──

const largest = (values: number[]) => (values.length ? Math.max(...values) : undefined);

const resourceSizes = ({ configManager }: RuleContext): SecurityResourceSizes => {
  const functions = [...configManager.functions, ...configManager.edgeLambdaFunctions] as StpLambdaFunction[];
  const containers = (configManager.allContainerWorkloads as StpContainerWorkload[]).map(({ resources }) => resources);
  return {
    // Functions without a value deploy with these defaults, which the guardrails check too.
    functionMemoryMB: largest(functions.map(({ memory }) => memory || 1024)),
    functionTimeoutSeconds: largest(functions.map(({ timeout }) => timeout || 20)),
    containerMemoryMB: largest(containers.flatMap((resources) => resources?.memory ?? [])),
    containerCpu: largest(containers.flatMap((resources) => resources?.cpu ?? []))
  };
};

const sortFindings = <Finding extends SecurityReportFinding>(findings: Finding[]) =>
  findings.toSorted(
    (a, b) =>
      SECURITY_SEVERITY_RANK[a.severity] - SECURITY_SEVERITY_RANK[b.severity] ||
      a.fingerprint.localeCompare(b.fingerprint)
  );

export type SecurityScanningPolicy = { enabled: boolean; dependencies: boolean; reason: string };

/**
 * Whether a stack's configuration is evaluated for security findings, and whether its dependencies are recorded for
 * the Console to check. The target AWS account's level in the Console wins; then `deploymentConfig.securityScanning`
 * decides per stack and stage. Both are on by default.
 */
export const resolveSecurityScanningPolicy = ({
  account,
  setting,
  stage
}: {
  account: SecurityScanningAccount | undefined;
  setting: SecurityScanningConfig | undefined;
  stage: string;
}): SecurityScanningPolicy => {
  if (account?.securityScanning === 'OFF') {
    return {
      enabled: false,
      dependencies: false,
      reason: `turned off for AWS account \`${account.name}\` in the Stacktape Console`
    };
  }
  if (setting?.enabled === false) {
    return { enabled: false, dependencies: false, reason: 'disabled by `deploymentConfig.securityScanning.enabled`' };
  }
  if (setting?.stages?.length && !setting.stages.includes(stage)) {
    return {
      enabled: false,
      dependencies: false,
      reason: `stage \`${stage}\` is not listed in \`deploymentConfig.securityScanning.stages\``
    };
  }
  return {
    enabled: true,
    dependencies: account?.securityScanning !== 'CONFIGURATION',
    reason: setting ? 'enabled by `deploymentConfig.securityScanning`' : 'enabled by default'
  };
};

/** A non-production stage reports the rule's lower non-production severity and remembers the production one. */
const atNonProductionSeverity = (finding: SecurityReportFinding): StageSecurityFinding => {
  const severity = getSecurityRule(finding.ruleId)?.nonProductionSeverity;
  if (!severity || SECURITY_SEVERITY_RANK[severity] <= SECURITY_SEVERITY_RANK[finding.severity]) return finding;
  return { ...finding, severity, productionSeverity: finding.severity };
};

const DECIDED_BY = {
  explicit: 'stackConfig.stageType',
  console: 'stacktape-console',
  inferred: 'stage-name'
} as const satisfies Record<StageClassification['source'], StagePurpose['decidedBy']>;

export const assessSecurityPosture = ({
  configManager,
  rawConfig,
  stackContext,
  consoleStageType
}: {
  configManager: ConfigManager;
  rawConfig: StacktapeConfig | null | undefined;
  stackContext: StackContext;
  /** The type chosen when the stage was created in the Stacktape Console, when the command knows it. */
  consoleStageType?: StageType;
}): SecurityPostureAssessment => {
  const { isProduction, source } = classifyStage({
    stageName: stackContext.stage,
    explicitStageType: configManager.stackConfig?.stageType,
    consoleStageType
  });
  const stage: StagePurpose = {
    name: stackContext.stage,
    purpose: isProduction ? 'production' : 'non-production',
    decidedBy: DECIDED_BY[source]
  };
  const context: RuleContext = { configManager, rawConfig, stackContext };
  const productionFindings = sortFindings([
    ...databaseRules(context),
    ...loadBalancerRules(context),
    ...bucketRules(context),
    ...iamRules(context),
    ...resilienceRules(context),
    ...secretRules(context)
  ]);
  const exposure = exposureEntries(context);
  const sizes = resourceSizes(context);
  if (isProduction)
    return { stage, findings: productionFindings, productionOnlyFindings: [], exposure, resourceSizes: sizes };
  const productionOnly = (finding: SecurityReportFinding) => getSecurityRule(finding.ruleId)?.productionOnly;
  return {
    stage,
    findings: sortFindings(
      productionFindings.filter((finding) => !productionOnly(finding)).map(atNonProductionSeverity)
    ),
    productionOnlyFindings: productionFindings.filter(productionOnly),
    exposure,
    resourceSizes: sizes
  };
};

/** `1 critical, 2 high, 1 low` or `no findings`, for the deploy output. */
export const summarizeSecurityFindings = (findings: ReadonlyArray<SecurityReportFinding>): string => {
  if (!findings.length) return 'no findings';
  const counts = new Map<SecurityFindingSeverity, number>();
  for (const finding of findings) counts.set(finding.severity, (counts.get(finding.severity) || 0) + 1);
  return [...counts.entries()]
    .toSorted(([a], [b]) => SECURITY_SEVERITY_RANK[a] - SECURITY_SEVERITY_RANK[b])
    .map(([severity, count]) => `${count} ${severity.toLowerCase()}`)
    .join(', ');
};
