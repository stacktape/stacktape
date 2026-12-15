import { stageCostLines } from './cost-lines';
import type { ConfigValue, CostLine, Finding, InvestigateFinding } from './findings';
import {
  metricSubjects,
  type ContainerServiceFacts,
  type DatabaseFacts,
  type DatabaseInstanceFacts,
  type FunctionFacts,
  type LogGroupFacts,
  type StageSnapshot,
  type StageTypeDecision
} from './snapshot';

/**
 * What the savings rules read about one stage, and what they answer. The rules run on Stacktape's servers: for
 * `stacktape cost` the CLI sends `CostRulesInput` to the Console API, and the Console's daily analysis builds the same
 * input from its own scan. Both then turn the answer into findings with `settleFindings`.
 *
 * The input is what leaves the user's machine, so the field lists below are the place to look when that matters. They
 * name every field the rules read and nothing else. Add one only for a rule that needs it, and then to the strict
 * schema in `@stacktape/console-api/cost-findings` and the list in the docs (`cli/cost`) too.
 */

const STAGE_FIELDS = [
  'awsAccountId',
  'region',
  'stackName',
  'stackId',
  'projectName',
  'stage',
  'deploymentVersion',
  'stackCreatedAt',
  'lastInfrastructureChangeAt',
  'preview',
  'sleepConfigured',
  'existingSleep',
  'backgroundWork',
  'entryPointGaps',
  'connections',
  'natGateways',
  'natInstances',
  'bastions',
  'loadBalancers',
  'httpApis',
  'takenAt',
  'windowDays',
  'prices'
] as const satisfies ReadonlyArray<keyof StageSnapshot>;

const SERVICE_FIELDS = [
  'resourceName',
  'resourceType',
  'serviceArn',
  'capacity',
  'cpuVcpu',
  'memoryMiB',
  'containerCpuUnits',
  'architecture',
  'desiredCount',
  'autoscaling',
  'minCount',
  'deploymentController',
  'daemon',
  'createdAt',
  'sizeSince',
  'ec2'
] as const satisfies ReadonlyArray<keyof ContainerServiceFacts>;

const DATABASE_FIELDS = [
  'resourceName',
  'engineType',
  'kind',
  'deletionProtection',
  'auroraStorage',
  'cannotStop',
  'serverlessV2'
] as const satisfies ReadonlyArray<keyof DatabaseFacts>;

const DATABASE_INSTANCE_FIELDS = [
  'identifier',
  'instanceClass',
  'role',
  'multiAz',
  'classSince',
  'storage',
  'smallerClasses'
] as const satisfies ReadonlyArray<keyof DatabaseInstanceFacts>;

const FUNCTION_FIELDS = [
  'resourceName',
  'resourceType',
  'functionName',
  'architecture'
] as const satisfies ReadonlyArray<keyof FunctionFacts>;

const LOG_GROUP_FIELDS = [
  'logGroupName',
  'resourceName',
  'retentionConfigPath',
  'retentionDays',
  'storedBytes',
  'logClass'
] as const satisfies ReadonlyArray<keyof LogGroupFacts>;

const LINE_FIELDS = [
  'id',
  'label',
  'quantityPerMonth',
  'unitPriceUsd',
  'billsWithZeroTraffic',
  'sleepShare'
] as const satisfies ReadonlyArray<keyof CostLine>;

export type RuleContainerService = Pick<ContainerServiceFacts, (typeof SERVICE_FIELDS)[number]>;
export type RuleDatabaseInstance = Pick<DatabaseInstanceFacts, (typeof DATABASE_INSTANCE_FIELDS)[number]>;
export type RuleDatabase = Pick<DatabaseFacts, (typeof DATABASE_FIELDS)[number]> & {
  instances: RuleDatabaseInstance[];
};
export type RuleCostLine = Pick<CostLine, (typeof LINE_FIELDS)[number]>;

/** Everything the rules read about a stage. */
export type CostRulesInput = Pick<StageSnapshot, (typeof STAGE_FIELDS)[number]> & {
  stageType: Pick<StageTypeDecision, 'type' | 'source'>;
  containerServices: RuleContainerService[];
  databases: RuleDatabase[];
  functions: Array<Pick<FunctionFacts, (typeof FUNCTION_FIELDS)[number]>>;
  logGroups: Array<Pick<LogGroupFacts, (typeof LOG_GROUP_FIELDS)[number]>>;
  /** Hourly series of the services, databases, NAT gateways and entry points. */
  metrics: StageSnapshot['metrics'];
  /** The stage as priced lines. What functions and logs use is in them, so those series are not part of `metrics`. */
  priced: { lines: RuleCostLine[]; missingLineIds: string[] };
};

const pick = <Value extends object, Key extends keyof Value>(
  value: Value,
  keys: ReadonlyArray<Key>
): Pick<Value, Key> =>
  Object.fromEntries(keys.flatMap((key) => (value[key] === undefined ? [] : [[key, value[key]]]))) as Pick<Value, Key>;

export const costRulesInputOf = (snapshot: StageSnapshot): CostRulesInput => {
  const priced = stageCostLines(snapshot);
  const onlyInLines = new Set([
    ...snapshot.functions.map((fn) => metricSubjects.function(fn.functionName)),
    ...snapshot.logGroups.map((logGroup) => metricSubjects.logGroup(logGroup.logGroupName))
  ]);
  return {
    ...pick(snapshot, STAGE_FIELDS),
    stageType: pick(snapshot.stageType, ['type', 'source']),
    containerServices: snapshot.containerServices.map((service) => pick(service, SERVICE_FIELDS)),
    databases: snapshot.databases.map((database) => ({
      ...pick(database, DATABASE_FIELDS),
      instances: database.instances.map((instance) => pick(instance, DATABASE_INSTANCE_FIELDS))
    })),
    functions: snapshot.functions.map((fn) => pick(fn, FUNCTION_FIELDS)),
    logGroups: snapshot.logGroups.map((logGroup) => pick(logGroup, LOG_GROUP_FIELDS)),
    metrics: Object.fromEntries(
      Object.entries(snapshot.metrics).filter(([key]) => !onlyInLines.has(key.slice(0, key.lastIndexOf('|'))))
    ),
    priced: { lines: priced.lines.map((line) => pick(line, LINE_FIELDS)), missingLineIds: priced.missingLineIds }
  };
};

/**
 * One edit as the installed config schema sees it: `value` at `path` (from the config root) in a config that holds
 * only what the schema needs to choose the right branch: the resource's `type` for a path under `resources`, and
 * `alongside` values such as a database engine's `type`.
 */
export type ConfigEditProbe = {
  resourceType?: string;
  path: Array<string | number>;
  value: ConfigValue;
  alongside?: Array<{ path: Array<string | number>; value: ConfigValue }>;
};

/**
 * A finding as the rules propose it. The rules do not know which config options the caller's Stacktape accepts, so a
 * proposed change is a finding only once `settleFindings` has checked its edits.
 */
export type ProposedFinding = {
  finding: Finding;
  /** Values the config schema needs next to the edits to choose the right branch, such as a database engine's type. */
  alongside?: ConfigEditProbe['alongside'];
  /** What to say when the config does not accept the edits. Without it, nothing is said. */
  otherwise?: InvestigateFinding;
};

/**
 * A rule that said nothing for lack of history. `resourceName` is set when the resource (or its current size) is
 * younger than the stage.
 */
export type HistorySkip = {
  ruleId: string;
  label: string;
  minimumDays: number;
  /** Whole days of history the stage or the resource has. */
  observedDays: number;
  resourceName?: string;
};

export type CostRulesAnswer = { proposed: ProposedFinding[]; tooLittleHistory: HistorySkip[] };

/**
 * The stage's findings, largest saving first, then investigations. A change is kept only when the config its reader
 * deploys with accepts every edit with its value (`supportsEdit`, from the installed config schema), so an option
 * that is not released there yet offers no edit and no figure.
 */
export const settleFindings = (
  proposed: ProposedFinding[],
  supportsEdit: (probe: ConfigEditProbe) => boolean
): Finding[] =>
  proposed
    .flatMap(({ finding, alongside, otherwise }): Finding[] => {
      if (finding.kind === 'investigate') return [finding];
      const accepted = finding.edits.every(
        ({ path, set }) =>
          set.state === 'absent' ||
          supportsEdit({
            ...(finding.resourceType ? { resourceType: finding.resourceType } : {}),
            path,
            value: set.value,
            ...(alongside ? { alongside } : {})
          })
      );
      if (accepted) return [finding];
      return otherwise ? [otherwise] : [];
    })
    .toSorted(
      (a, b) =>
        (b.monthlySavingUsd ?? -1) - (a.monthlySavingUsd ?? -1) ||
        Number(a.kind === 'investigate') - Number(b.kind === 'investigate') ||
        a.key.localeCompare(b.key)
    );
