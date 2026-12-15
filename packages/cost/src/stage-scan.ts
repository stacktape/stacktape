import type { StacktapeConfig } from '@stacktape/config';
import { DEFAULT_NAT_INSTANCE_SIZE } from '@stacktape/config/nat';
import {
  isDirectiveExpression,
  isProductionForDirectives,
  resolveIfProd
} from '@stacktape/config-authoring/directive-expressions';
import type { ChangeFinding, CostLine, Finding } from './findings';
import {
  costRulesInputOf,
  settleFindings,
  type ConfigEditProbe,
  type CostRulesAnswer,
  type CostRulesInput,
  type HistorySkip
} from './rules-contract';
import { NAT_INSTANCES_SLEEP_KEY, planSleepOf } from './cost-lines';
import { stageCost, stageScenario, type StageCost, type StageScenario } from './scenario';
import { estimateWithSleep, sleepAwakeShare } from './sleep-plan';
import {
  SCAN_WINDOW_DAYS,
  buildSnapshot,
  metricKey,
  metricRequests,
  metricSubjects,
  priceProducts,
  resolvePrices,
  windowEndFor,
  type MetricName,
  type PriceCatalog,
  type StageFacts,
  type StageSnapshot,
  type StageTypeDecision
} from './snapshot';
import {
  errorName,
  readMetrics,
  readStageFacts,
  type CostScanSend,
  type DeployedConfigText,
  type ScannedStack
} from './stage-reads';

/**
 * One stage from its stack to its findings, its monthly estimate and the saving of its findings applied together.
 * `stacktape cost` and the Console's daily analysis both run this, so the same stage gets the same findings and the
 * same figures from both. AWS reads go through the caller's `send` (see `./stage-reads`); prices through the caller's
 * price source (`@stacktape/pricing/source`), which both build on the same estimator.
 */

// ---------------------------------------------------------------------------------------------------------------
// The deploy estimator

/**
 * The parts of `@stacktape/pricing`'s `StackPricingEstimate` this module reads. The estimator itself is passed in by
 * the caller (both pass `@stacktape/pricing`'s), so this package does not compile the pricing package.
 */
export type StackEstimateShape = {
  resourcesBreakdown: Record<
    string,
    {
      priceInfo: {
        costBreakdown: Array<{
          name: string;
          priceModel: string;
          unsupportedProduct?: boolean | undefined;
          pricePerMonth?: number | false | undefined;
          pricePerMonthUpper?: number | false | undefined;
          /** The charge ends while sleep stops the resource. */
          stopsWithCompute?: boolean | undefined;
        }>;
      };
    }
  >;
};

/** The parts of `@stacktape/pricing`'s `PriceSummary` this module reads. */
export type PriceSummaryShape = {
  fixed: { monthlyUsd: number };
  /** Set when the summary counts the config's `sleep` (`./sleep-plan`'s `estimateWithSleep`). */
  sleep?: unknown;
  usage: Array<{ resourceName: string; description: string }>;
  unpriced: Array<{ resourceName: string; reason: string; alwaysBills: boolean; fixedCostUnknown: boolean }>;
};

/**
 * The deploy estimate of a config and its summary, as `stacktape deploy` shows them. `estimate` prices the config as if
 * it never slept; `summary` counts its `sleep` (`./sleep-plan`'s `estimateWithSleep`).
 */
export type StageEstimator<Summary extends PriceSummaryShape> = (input: {
  config: StacktapeConfig;
  region: string;
  sharedNetwork: boolean;
  /** Aurora databases whose deployed cluster is I/O-Optimized, which the config cannot say. */
  ioOptimizedDatabases?: readonly string[];
}) => Promise<{ estimate: StackEstimateShape; summary: Summary }>;

/** Where the scan gets regional list prices: `@stacktape/pricing/source`'s price source. */
export type StagePriceSource = { getPrices: (productNames: string[]) => Promise<PriceCatalog> };

/** The estimator's name for the stack's NAT, shown as `NAT` (as `@stacktape/pricing/summary` shows it). */
const displayResourceName = (resourceName: string) => (resourceName === NAT_KEY ? 'NAT' : resourceName);

// ---------------------------------------------------------------------------------------------------------------
// The deployed config

/**
 * Properties whose values the estimator never reads, at any depth of a resource. A directive under one of them leaves
 * the price unchanged, so it must not stop the comparison. Anything not listed counts as priced: a key missing here
 * only skips a comparison, while a priced key listed here would compare a wrong price.
 */
const KEYS_WITHOUT_PRICE_EFFECT = new Set([
  // Values the application reads: environment variables, secrets and passwords.
  'environment',
  'injectEnvironment',
  'secrets',
  'credentials',
  'defaultUserPassword',
  'adminUserCredentials',
  'identityProviders',
  'logForwarding',
  'parameters',
  'resourceProperties',
  // Names, descriptions, tags and references to things outside the stack.
  'name',
  'dbName',
  'description',
  'tags',
  'customCertificateArn',
  'customCertificateArns',
  'kmsKeyArn',
  'encryptionKeyArn',
  // Wiring, packaging and routing.
  'connectTo',
  'iamRoleStatements',
  'events',
  'customDomains',
  'domainNames',
  'packaging',
  'cors',
  'routeRewrites',
  'healthCheck',
  'layers',
  'notificationTargets',
  // A user pool's sender address and its Lambda triggers: Cognito bills monthly active users either way.
  'emailConfiguration',
  'hooks'
]);

const containsPricedDirective = (value: unknown): boolean => {
  if (typeof value === 'string' && isDirectiveExpression(value)) return true;
  if (Array.isArray(value)) return value.some(containsPricedDirective);
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).some(
      ([key, child]) => !KEYS_WITHOUT_PRICE_EFFECT.has(key) && containsPricedDirective(child)
    );
  }
  return false;
};

/**
 * Resources (and `stackConfig.nat`/`vpc`) whose priced settings come from a directive. The deployed configuration is
 * stored as authored, so such a value cannot be resolved again offline and would price as something else. Alarms
 * and overrides count: alarm metrics are priced, and an override can change a size.
 */
export const findPricedDirectives = (config: StacktapeConfig): string[] => [
  ...Object.entries(config.resources ?? {})
    .filter(([, resource]) => containsPricedDirective(resource))
    .map(([resourceName]) => resourceName),
  ...(['nat', 'vpc'] as const)
    .filter((key) => containsPricedDirective(config.stackConfig?.[key]))
    .map((key) => `stackConfig.${key}`)
];

/** Directives whose value the scan knows without running the CLI: the stage, the region and the account. */
const KNOWN_DIRECTIVES = ['Stage', 'IsProd', 'Region', 'AwsAccountId'] as const;

/**
 * The config with every value that is exactly `$Stage()`, `$IsProd()`, `$Region()` or `$AwsAccountId()` replaced by
 * what the scan knows, and every `$IfProd()` by the argument this stage got, so a size or count set from them is priced
 * instead of left unknown. Other directives stay as written.
 */
export const resolveKnownDirectives = (
  config: StacktapeConfig,
  known: { stage: string; region: string; awsAccountId: string }
): StacktapeConfig => {
  const isProduction = isProductionForDirectives({ stage: known.stage, config });
  const values: Record<(typeof KNOWN_DIRECTIVES)[number], string | boolean> = {
    Stage: known.stage,
    IsProd: isProduction,
    Region: known.region,
    AwsAccountId: known.awsAccountId
  };
  const resolve = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const chosen = isDirectiveExpression(value) ? resolveIfProd(value, isProduction) : value;
      const name = KNOWN_DIRECTIVES.find((directive) => chosen === `$${directive}()`);
      return name ? values[name] : chosen;
    }
    if (Array.isArray(value)) return value.map(resolve);
    if (isPlainObject(value))
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolve(child)]));
    return value;
  };
  return resolve(config) as StacktapeConfig;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The stored config, already parsed, as a configuration, or why it cannot be priced. The caller parses the YAML
 * quietly: the stored config can hold environment values, and a parser's warnings quote its lines.
 */
export const storedConfigOf = (parsed: unknown): StacktapeConfig | string => {
  if (!isPlainObject(parsed)) return 'it is not a configuration';
  if (parsed.resources !== undefined && !isPlainObject(parsed.resources)) return 'its `resources` is not a map';
  const damaged = Object.entries(parsed.resources ?? {}).find(
    ([, resource]) => !isPlainObject(resource) || typeof resource.type !== 'string'
  );
  if (damaged) return `its resource ${damaged[0]} has no type`;
  if (parsed.stackConfig !== undefined && !isPlainObject(parsed.stackConfig)) return 'its `stackConfig` is not a map';
  return { ...parsed, resources: parsed.resources ?? {} } as StacktapeConfig;
};

// ---------------------------------------------------------------------------------------------------------------
// One basis for every amount

/**
 * One basis for every amount of a stage. The stage's cost now is the deploy estimate of its deployed config; a saving
 * is computed on the scan's cost lines of what is deployed. The two agree only when what is deployed matches the config
 * (the same task size and count, instance class, storage) and both use the same month. This module checks that per
 * resource, and every finding goes through `alignFindings` before it is shown or added up.
 */

/** The estimator's key for the stack's NAT, which the scan's NAT lines belong to. */
const NAT_KEY = 'vpc nat';
/** Products whose amount the config fixes and a deployed resource can drift from: sizes, counts, classes, storage. */
const SIZED_PRODUCT = /^(ECS-cpu-|ECS-memory-|EC2-instance-|RDS-|VPC-nat-gateway$)/;
/** Amounts closer than this are the same: both sides price the same quantities with the same snapshot. */
const toleranceFor = (amount: number) => 0.01 + amount * 0.001;

const lineCostUsd = (line: CostLine) => line.quantityPerMonth * line.unitPriceUsd;

/** The deploy estimate's resource a scan line belongs to. */
export const estimateKeyOf = (line: CostLine) =>
  line.resourceName ?? (line.id.startsWith('nat') ? NAT_KEY : `(${line.label})`);

/** The deploy estimate's fixed monthly amounts, unrounded, per resource and price product. */
export type EstimateBasis = Map<string, Map<string, number>>;

/** Fixed products (flat, with a monthly price), as the price summary counts them, but without rounding. */
export const estimateBasis = (estimate: StackEstimateShape): EstimateBasis => {
  const basis: EstimateBasis = new Map();
  for (const [resourceName, resource] of Object.entries(estimate.resourcesBreakdown)) {
    const products = new Map<string, number>();
    for (const product of resource.priceInfo.costBreakdown) {
      if (product.unsupportedProduct || product.priceModel !== 'flat' || typeof product.pricePerMonth !== 'number')
        continue;
      products.set(product.name, (products.get(product.name) ?? 0) + product.pricePerMonth);
    }
    basis.set(resourceName, products);
  }
  return basis;
};

const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);

/** The stage's fixed monthly amount from the deploy estimate, unrounded, so stages add up before one rounding. */
export const exactFixedMonthlyUsd = (basis: EstimateBasis) =>
  sum([...basis.values()].map((products) => sum(products.values())));

/**
 * `exactFixedMonthlyUsd` of a config with its `sleep` (`estimateWithSleep`), as the deploy estimate's summary shows it.
 * `estimate` prices the config as if it never slept.
 */
export const fixedMonthlyUsdWithSleep = ({ config, estimate }: { config: unknown; estimate: StackEstimateShape }) =>
  exactFixedMonthlyUsd(estimateBasis(estimateWithSleep({ config, estimate })?.estimate ?? estimate));

/**
 * Resources whose deployed size differs from what their config prices, with the products that differ: storage that
 * grew, a class or a task count changed outside the config. Their estimate is unknown, and no saving on them is shown.
 */
export const driftedResources = (lines: CostLine[], basis: EstimateBasis): Map<string, string[]> => {
  const deployed = new Map<string, Map<string, number>>();
  for (const line of lines) {
    if (!line.billsWithZeroTraffic || !SIZED_PRODUCT.test(line.productName)) continue;
    const key = estimateKeyOf(line);
    const products = deployed.get(key) ?? new Map<string, number>();
    // The deploy estimate prices a whole month; a line the stage's sleep stops part of the month is compared as one.
    const fullMonth = lineCostUsd(line) / (line.sleepShare || 1);
    products.set(line.productName, (products.get(line.productName) ?? 0) + fullMonth);
    deployed.set(key, products);
  }
  const drifted = new Map<string, string[]>();
  for (const [key, products] of deployed) {
    const estimated = basis.get(key);
    const differing = [...products].filter(([product, amount]) => {
      const configured = estimated?.get(product) ?? 0;
      return Math.abs(amount - configured) > toleranceFor(Math.max(amount, configured));
    });
    if (differing.length)
      drifted.set(
        key,
        differing.map(([product]) => product)
      );
  }
  return drifted;
};

const withheld = (finding: ChangeFinding, reason: string): ChangeFinding => ({
  ...finding,
  monthlySavingUsd: null,
  effects: [],
  warnings: [...finding.warnings, reason]
});

/**
 * Every finding, with its saving kept only when it is on the same basis as the cost now and no larger than what it
 * changes costs now. With no deploy estimate (`basis` null) the cost now is the scan's own pricing of what is deployed.
 */
export const alignFindings = ({
  findings,
  lines,
  basis,
  drifted
}: {
  findings: Finding[];
  lines: CostLine[];
  basis: EstimateBasis | null;
  drifted: Map<string, string[]>;
}): Finding[] => {
  const costNow = (key: string) => {
    const usage = sum(
      lines.filter((line) => estimateKeyOf(line) === key && !line.billsWithZeroTraffic).map(lineCostUsd)
    );
    if (!basis) return sum(lines.filter((line) => estimateKeyOf(line) === key).map(lineCostUsd));
    return sum(basis.get(key)?.values() ?? []) + usage;
  };
  return findings.map((finding) => {
    if (finding.kind !== 'change' || finding.monthlySavingUsd === null) return finding;
    const touched = new Set(
      finding.effects.flatMap((effect) => {
        if (effect.kind === 'add-line') return [];
        const line = lines.find((candidate) => candidate.id === effect.lineId);
        return line ? [estimateKeyOf(line)] : [];
      })
    );
    const differing = [...touched].filter((key) => drifted.has(key));
    if (differing.length) {
      return withheld(
        finding,
        `No saving is shown: ${differing.join(', ')} as deployed differs from its config, so what it costs now is not known.`
      );
    }
    const now = sum([...touched].map(costNow));
    if (finding.monthlySavingUsd > now + toleranceFor(now)) {
      return withheld(finding, 'No saving is shown: it would be more than what the change affects costs now.');
    }
    return finding;
  });
};

export type CostStageEstimate<Summary extends PriceSummaryShape = PriceSummaryShape> =
  | {
      basis: 'deployed-config';
      summary: Summary;
      /** `stacktapeOwn`: the use of Stacktape's own functions and their logs, not of a resource of the config. */
      observedUsage: Array<{ label: string; monthlyUsd: number; stacktapeOwn?: true }>;
      knownMonthlyUsd: number | null;
      /** `knownMonthlyUsd` leaves out the charges in `notMeasured`: the cost is at least that much. */
      lowerBound: boolean;
      /** Why the known monthly cost is null, in plain words. */
      unknownBecause: string[];
      /** Per-use charges of the deployed config the scan did not measure or the estimator could not price. */
      notMeasured: string[];
    }
  | { basis: 'unavailable'; reason: string };

type MeasuredFacts = Pick<StageSnapshot, 'functions' | 'logGroups' | 'natGateways' | 'metrics'>;

const wasRead = (snapshot: MeasuredFacts, subject: string, metric: MetricName) =>
  snapshot.metrics[metricKey(subject, metric)] !== undefined;

const functionUseRead = (snapshot: MeasuredFacts, resourceName: string) =>
  snapshot.functions.some(
    (fn) =>
      fn.resourceName === resourceName &&
      wasRead(snapshot, metricSubjects.function(fn.functionName), 'durationMs') &&
      wasRead(snapshot, metricSubjects.function(fn.functionName), 'invocations')
  );

const logGroupsOf = (snapshot: MeasuredFacts, resourceName: string) =>
  snapshot.logGroups.filter((group) => group.resourceName === resourceName && group.logClass === 'standard');

/**
 * Which per-use charges of the deploy estimate the scan measured, by the estimate's description. A charge not listed
 * here, or of a resource the scan did not read, is not measured, so the stage's amount is only a lower bound.
 */
const MEASURED_USAGE: Array<{
  description: RegExp;
  measured: (snapshot: MeasuredFacts, resourceName: string) => boolean;
}> = [
  { description: /^Lambda (requests|compute|compute \(arm64\))$/, measured: functionUseRead },
  {
    description: /^Log data ingested into CloudWatch$/,
    measured: (snapshot, resourceName) => {
      const groups = logGroupsOf(snapshot, resourceName);
      return (
        groups.length > 0 &&
        groups.every((group) => wasRead(snapshot, metricSubjects.logGroup(group.logGroupName), 'incomingBytes'))
      );
    }
  },
  {
    description: /^Log data stored in CloudWatch$/,
    measured: (snapshot, resourceName) => logGroupsOf(snapshot, resourceName).length > 0
  },
  {
    description: /^Data processed by the NAT Gateways$/,
    measured: (snapshot) =>
      snapshot.natGateways.length > 0 &&
      snapshot.natGateways.every(
        (gateway) =>
          wasRead(snapshot, metricSubjects.natGateway(gateway.natGatewayId), 'bytesFromVpc') &&
          wasRead(snapshot, metricSubjects.natGateway(gateway.natGatewayId), 'bytesFromInternet')
      )
  }
];

/**
 * The stage's monthly estimate: the deploy estimate of its deployed config, plus what the scan measured of what that
 * estimate prices per use (and stored logs, which it does not price). Unknown when a charge that bills whatever the
 * traffic has no price; a lower bound when a per-use charge was not measured.
 */
export const deployedConfigEstimate = <Summary extends PriceSummaryShape>({
  summary,
  exactFixedUsd = summary.fixed.monthlyUsd,
  drifted = new Map(),
  snapshot,
  before
}: {
  summary: Summary;
  /** The fixed amount without rounding (see `alignFindings`), so stages add up before one rounding. */
  exactFixedUsd?: number;
  /** Resources whose deployed size differs from their config (`driftedResources`): their cost is unknown. */
  drifted?: Map<string, string[]>;
  snapshot: MeasuredFacts;
  before: Pick<StageCost, 'lines' | 'missingPrices'>;
}): CostStageEstimate<Summary> => {
  const observedUsage = before.lines
    .filter((line) => !line.billsWithZeroTraffic || line.productName.startsWith('CloudWatch-logs-'))
    .map((line) => {
      const item: { label: string; monthlyUsd: number; stacktapeOwn?: true } = {
        label: line.label,
        monthlyUsd: line.quantityPerMonth * line.unitPriceUsd
      };
      if (line.stacktapeOwn) item.stacktapeOwn = true;
      return item;
    });
  const unknownBecause = [
    ...summary.unpriced
      .filter(({ alwaysBills, fixedCostUnknown }) => alwaysBills || fixedCostUnknown)
      .map(
        ({ resourceName, reason }) =>
          `${displayResourceName(resourceName)} is not priced (${reason.replace(/\.$/, '')})`
      ),
    ...before.missingPrices.map((product) => `no price for ${product}`),
    ...[...drifted].map(
      ([resourceName, products]) =>
        `${displayResourceName(resourceName)} as deployed differs from its config (${products.join(', ')}), for example storage that grew or a size changed outside the config`
    )
  ];
  const unmeasured = new Map<string, string[]>();
  for (const usage of summary.usage) {
    const rule = MEASURED_USAGE.find(({ description }) => description.test(usage.description));
    if (rule?.measured(snapshot, usage.resourceName)) continue;
    unmeasured.set(usage.description, [
      ...(unmeasured.get(usage.description) ?? []),
      displayResourceName(usage.resourceName)
    ]);
  }
  // A per-use charge the estimator has no price for is not zero either: the amount is a lower bound.
  const unpricedUse = summary.unpriced
    .filter(({ alwaysBills, fixedCostUnknown }) => !alwaysBills && !fixedCostUnknown)
    .map(({ resourceName, reason }) => `${displayResourceName(resourceName)}: ${reason.replace(/\.$/, '')}`);
  const notMeasured = [
    ...[...unmeasured].map(([description, resources]) => `${description} (${resources.join(', ')})`),
    ...unpricedUse
  ];
  return {
    basis: 'deployed-config',
    summary,
    observedUsage,
    knownMonthlyUsd: unknownBecause.length
      ? null
      : exactFixedUsd + observedUsage.reduce((total, usage) => total + usage.monthlyUsd, 0),
    lowerBound: notMeasured.length > 0,
    unknownBecause,
    notMeasured
  };
};

// ---------------------------------------------------------------------------------------------------------------
// The stage scan

/** The config the stage's last deploy stored, parsed quietly; never written anywhere. */
export type DeployedConfig =
  | {
      state: 'read';
      config: StacktapeConfig;
      /**
       * `stackConfig.stageType` as written, for the caller's stage type decision. A present value that is not a stage
       * type (a directive the CLI resolved at deploy time, a typo) cannot be read: the stage counts as production.
       */
      declaredStageType: { state: 'absent' } | { state: 'present'; value: unknown };
      /** Priced settings that come from a directive: the config cannot be priced again offline. */
      pricedDirectives: string[];
    }
  /** No config is stored for the current deploy: nothing about the stage follows from it. */
  | { state: 'absent'; reason: string }
  /** A config exists, or may exist, but could not be read or used: the stage counts as production. */
  | { state: 'unreadable'; reason: string };

/** The `minInstances` and `instanceSize` defaults of the deploy and the estimate (`@stacktape/pricing`). */
const DEFAULT_TASK_COUNT = 1;
const DEFAULT_BASTION_INSTANCE_SIZE = 't3.micro';

/**
 * A stage scanned while its sleep has stopped it: AWS shows services without tasks and bastion and NAT groups without
 * instances. What the sleep plan stops is sized as the deployed config runs it awake (`scaling.minInstances`,
 * `instanceSize`), so its cost lines price the awake hours instead of nothing. A service that scales keeps its
 * scaling minimum through the sleep and needs nothing here. Something at 0 that the sleep does not stop stays at 0.
 */
export const sizeWhatSleepStopped = (facts: StageFacts, config: StacktapeConfig) => {
  if (!facts.connections) return;
  const propertiesOf = (name: string) =>
    (
      config.resources?.[name] as
        | { properties?: { scaling?: { minInstances?: unknown }; instanceSize?: unknown } }
        | undefined
    )?.properties ?? {};
  const asleep: string[] = [];
  // The plan stops NAT instances only when it sees them, so the stopped ones come first.
  const nat = (config.stackConfig as { nat?: unknown } | undefined)?.nat;
  const natSize = nat && typeof nat === 'object' ? (nat as { instanceSize?: unknown }).instanceSize : undefined;
  const natInstances = facts.natInstances;
  if (!natInstances.length && facts.emptyNatInstanceGroups) {
    const instanceType = typeof natSize === 'string' ? natSize : DEFAULT_NAT_INSTANCE_SIZE;
    facts.natInstances = Array.from({ length: facts.emptyNatInstanceGroups }, () => ({ instanceType }));
  }
  const plan = planSleepOf(facts, facts.connections, facts.existingSleep?.whenIdle);
  if (facts.natInstances !== natInstances) {
    if (plan.natInstancesStop) asleep.push(NAT_INSTANCES_SLEEP_KEY);
    else facts.natInstances = natInstances;
  }
  for (const service of facts.containerServices) {
    if (!plan.services.includes(service.resourceName)) continue;
    if (service.capacity === 'ec2' || service.autoscaling || service.desiredCount !== 0) continue;
    const minInstances = propertiesOf(service.resourceName).scaling?.minInstances;
    service.desiredCount = typeof minInstances === 'number' ? minInstances : DEFAULT_TASK_COUNT;
    asleep.push(service.resourceName);
  }
  for (const bastion of facts.bastions) {
    if (!plan.bastions.includes(bastion.resourceName) || bastion.instanceTypes.length) continue;
    const instanceSize = propertiesOf(bastion.resourceName).instanceSize;
    bastion.instanceTypes = [typeof instanceSize === 'string' ? instanceSize : DEFAULT_BASTION_INSTANCE_SIZE];
    asleep.push(bastion.resourceName);
  }
  if (asleep.length) facts.asleepAtScan = asleep;
};

/**
 * The deployed config from what `readDeployedConfigText` returned. `parse` is the caller's YAML parser; it must print
 * nothing and throw an error that quotes nothing, because the stored config can hold environment values.
 */
export const deployedConfigOf = (read: DeployedConfigText, parse: (text: string) => unknown): DeployedConfig => {
  if (read.state !== 'read') return { state: read.state, reason: read.reason };
  let parsed: unknown;
  try {
    parsed = parse(read.text);
  } catch {
    return { state: 'unreadable', reason: 'the deployed config is not valid YAML' };
  }
  const config = storedConfigOf(parsed);
  if (typeof config === 'string') return { state: 'unreadable', reason: `the deployed config is unusable: ${config}` };
  const stackConfig = config.stackConfig as Record<string, unknown> | undefined;
  return {
    state: 'read',
    config,
    declaredStageType:
      stackConfig && Object.hasOwn(stackConfig, 'stageType') && stackConfig.stageType !== undefined
        ? { state: 'present', value: stackConfig.stageType }
        : { state: 'absent' },
    pricedDirectives: findPricedDirectives(config)
  };
};

export type StageScan<Summary extends PriceSummaryShape = PriceSummaryShape> = {
  facts: StageFacts;
  snapshot: StageSnapshot;
  /** The rules' findings, each saving aligned with the stage estimate (`alignFindings`). */
  findings: Finding[];
  /** The rules that said nothing for lack of history. */
  tooLittleHistory: HistorySkip[];
  /** The scan's own pricing of what is deployed. */
  before: StageCost;
  /** The priced changes applied together and priced once. */
  scenario: StageScenario;
  estimate: CostStageEstimate<Summary>;
  /** `scenario` before minus after, per month; null when no change is priced. */
  savingUsd: number | null;
  metricsRequested: number;
};

/**
 * Reads the stage, prices it and has the rules judge it. The stage type is the caller's decision (see
 * `StageTypeDecision`). The rules are not in this package: `runRules` sends their input to the Console API (the CLI) or
 * calls them (the Console). A `runRules` that throws fails the scan, so a scan never reports "no savings" without them.
 * `supportsEdit` is the caller's check of the config schema its users deploy with.
 */
export const scanStage = async <Summary extends PriceSummaryShape>({
  send,
  priceSource,
  estimator,
  stack,
  awsAccountId,
  region,
  takenAt,
  stageType,
  deployed,
  runRules,
  supportsEdit
}: {
  send: CostScanSend;
  priceSource: StagePriceSource;
  /** `@stacktape/pricing`'s deploy estimate on the same price source. */
  estimator: StageEstimator<Summary>;
  stack: ScannedStack;
  awsAccountId: string;
  region: string;
  takenAt: Date;
  stageType: StageTypeDecision;
  deployed: DeployedConfig;
  runRules: (input: CostRulesInput) => CostRulesAnswer | Promise<CostRulesAnswer>;
  supportsEdit: (probe: ConfigEditProbe) => boolean;
}): Promise<StageScan<Summary>> => {
  const { facts, sharedNetwork } = await readStageFacts({
    send,
    stack,
    awsAccountId,
    region,
    takenAt,
    windowDays: SCAN_WINDOW_DAYS,
    stageType
  });
  const config =
    deployed.state === 'read'
      ? resolveKnownDirectives(deployed.config, { stage: stack.stage, region, awsAccountId })
      : null;
  if (config) {
    // What a sleep would keep awake because an awake resource connects to it.
    const connectTo = Object.fromEntries(
      Object.entries(config.resources ?? {}).map(([name, resource]) => {
        const targets = (resource as { properties?: { connectTo?: unknown } } | null)?.properties?.connectTo;
        return [name, (Array.isArray(targets) ? targets : []).filter((target) => typeof target === 'string')];
      })
    );
    const sleep = (config.stackConfig as { sleep?: unknown } | undefined)?.sleep as
      | { keepAwake?: unknown; awakeHours?: unknown; whenIdle?: unknown }
      | false
      | undefined;
    const keepAwake = sleep ? sleep.keepAwake : undefined;
    facts.connections = {
      connectTo,
      keepAwake: (Array.isArray(keepAwake) ? keepAwake : []).filter((name) => typeof name === 'string')
    };
    // The hours the stage's own sleep keeps it awake, for what it already stops.
    if (facts.sleepConfigured && sleep && typeof sleep === 'object') {
      const whenIdle = sleep.whenIdle !== undefined && sleep.whenIdle !== false;
      const stopsDatabase = planSleepOf(facts, facts.connections, whenIdle).databases.length > 0;
      facts.existingSleep = { awakeShare: sleepAwakeShare(sleep, { stopsDatabase }), whenIdle };
      sizeWhatSleepStopped(facts, config);
    }
  }
  const requests = metricRequests(facts);
  const metrics = await readMetrics({
    send,
    requests,
    windowEnd: windowEndFor(takenAt),
    windowDays: SCAN_WINDOW_DAYS
  });
  if (metrics.unreadable.length) facts.unreadable.push(`${metrics.unreadable.length} of ${requests.length} metrics`);
  const catalog = await priceSource.getPrices(priceProducts(facts));
  const snapshot = buildSnapshot({ facts, takenAt, metrics: metrics.series, prices: resolvePrices(catalog, region) });
  const answer = await runRules(costRulesInputOf(snapshot));
  const ruleFindings = settleFindings(answer.proposed, supportsEdit);
  const before = stageCost(snapshot);

  let estimate: CostStageEstimate<Summary>;
  let basis: EstimateBasis | null = null;
  let drifted = new Map<string, string[]>();
  const pricedDirectives = config ? findPricedDirectives(config) : [];
  if (deployed.state !== 'read' || !config) {
    estimate = {
      basis: 'unavailable',
      reason: deployed.state === 'read' ? 'the deployed config is empty' : deployed.reason
    };
  } else if (pricedDirectives.length) {
    estimate = {
      basis: 'unavailable',
      reason: `the deployed config sets ${pricedDirectives.join(', ')} with directives that cannot be resolved again`
    };
  } else {
    try {
      const priced = await estimator({
        config,
        region,
        sharedNetwork,
        ioOptimizedDatabases: facts.databases
          .filter((database) => database.auroraStorage === 'io-optimized')
          .map((database) => database.resourceName)
      });
      // Deployed resources are compared with the estimate as if the stage never slept. The stage's cost counts its
      // sleep when the summary does, so the amount and the summary shown with it agree.
      basis = estimateBasis(priced.estimate);
      drifted = driftedResources(before.lines, basis);
      estimate = deployedConfigEstimate({
        summary: priced.summary,
        exactFixedUsd: priced.summary.sleep
          ? fixedMonthlyUsdWithSleep({ config, estimate: priced.estimate })
          : exactFixedMonthlyUsd(basis),
        drifted,
        snapshot,
        before
      });
    } catch (error) {
      estimate = { basis: 'unavailable', reason: `the deployed config could not be priced (${errorName(error)})` };
    }
  }

  // Every finding's saving on the basis of the cost now, and never above it.
  const findings = alignFindings({ findings: ruleFindings, lines: before.lines, basis, drifted });
  const scenario = stageScenario(snapshot, findings);
  return {
    facts,
    snapshot,
    findings,
    tooLittleHistory: answer.tooLittleHistory,
    before,
    scenario,
    estimate,
    // Rounded once, to the cent, as each finding's saving is.
    savingUsd: scenario.applied.length
      ? Math.round((scenario.before.totalUsd - scenario.after.totalUsd) * 100) / 100
      : null,
    metricsRequested: requests.length
  };
};
