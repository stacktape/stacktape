import { globalStateManager } from '@application-services/global-state-manager';
import { stacktapeTrpcApiManager } from '@application-services/stacktape-trpc-api-manager';
import { tuiManager } from '@application-services/tui-manager';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { runCostRules, type RunCostRulesOptions } from '@stacktape/cost/rules';
import { stageCost, stageScenario } from '@stacktape/cost/scenario';
import {
  SCAN_WINDOW_DAYS,
  buildSnapshot,
  metricReadCostUsd,
  metricRequests,
  priceProducts,
  resolvePrices,
  windowEndFor
} from '@stacktape/cost/snapshot';
import { createSnapshotPriceSource } from '@stacktape/pricing/source';
import {
  alignFindings,
  driftedResources,
  estimateBasis,
  exactFixedMonthlyUsd,
  type EstimateBasis
} from '@domain-services/cost/basis';
import { createConfigEditSupport } from '@domain-services/cost/config-options';
import { readOnlyGuard } from '@domain-services/cost/read-only-guard';
import {
  buildCostResult,
  deployedConfigEstimate,
  formatCostReport,
  stageTypeDecidedBy,
  type CostAgentResultV1,
  type CostStageEstimate,
  type CostStageResult
} from '@domain-services/cost/report';
import {
  COST_SCAN_CLIENT_CLASSES,
  errorName,
  listStacktapeStacks,
  readMetrics,
  readStageFacts,
  type ConsoleStageTypes,
  type CostScanClients,
  type ScannedStack
} from '@domain-services/cost/stage-facts';
import { estimateConfigPrice } from '@domain-services/price-estimate/estimate';
import { loadPriceSnapshot, type LoadedPriceSnapshot } from '@domain-services/price-estimate/snapshot';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { isAgentMode } from '../_utils/agent-mode';
import { initializeLocalReadOnlyAwsCommand } from '../_utils/initialization';

/** A client with this run's credentials and region that can only read. */
const createReadOnlyClient: typeof awsSdkManager.createClient = (Client, overrides) => {
  const client = awsSdkManager.createClient(Client, overrides);
  client.middlewareStack.use(readOnlyGuard);
  return client;
};

export const createCostScanClients = (): CostScanClients => {
  const create = createReadOnlyClient;
  const classes = COST_SCAN_CLIENT_CLASSES;
  return {
    cloudFormation: create(classes.cloudFormation),
    ecs: create(classes.ecs),
    rds: create(classes.rds),
    ec2: create(classes.ec2),
    loadBalancers: create(classes.loadBalancers),
    logs: create(classes.logs),
    cloudWatch: create(classes.cloudWatch),
    lambda: create(classes.lambda),
    autoScaling: create(classes.autoScaling),
    applicationAutoScaling: create(classes.applicationAutoScaling),
    httpApis: create(classes.httpApis),
    s3: create(classes.s3)
  };
};

/**
 * Signed in, the Console's record of each stage's declared type and the type chosen in the Console, read with a
 * read-only query. Without an account there is none; a failed read makes the stages production.
 */
const readConsoleStageTypes = async (): Promise<(projectName: string) => ConsoleStageTypes> => {
  if (globalStateManager.isAccountFree) return () => ({ state: 'not-signed-in' });
  try {
    await stacktapeTrpcApiManager.init({ apiKey: globalStateManager.apiKey });
    const data = await stacktapeTrpcApiManager.apiClient.currentUserAndOrgData();
    return (projectName) => {
      const project = data.projects.find(({ name }) => name === projectName);
      return {
        state: 'read',
        projectFound: project !== undefined,
        projectScoped: data.isProjectScoped,
        deployedStageTypes: project?.deployedStageTypes ?? {},
        consoleStageTypes: project?.consoleStageTypes ?? {}
      };
    };
  } catch (error) {
    const reason = `could not be read (${errorName(error)})`;
    return () => ({ state: 'unreadable', reason });
  }
};

/** One stage from its stack to its findings and repriced total. */
export const scanStage = async ({
  clients,
  prices,
  stack,
  awsAccountId,
  region,
  takenAt,
  consoleStageTypes,
  rules
}: {
  clients: CostScanClients;
  prices: LoadedPriceSnapshot;
  stack: ScannedStack;
  awsAccountId: string;
  region: string;
  takenAt: Date;
  consoleStageTypes: ConsoleStageTypes;
  rules: RunCostRulesOptions;
}) => {
  const { facts, deployed, sharedNetwork } = await readStageFacts({
    clients,
    stack,
    awsAccountId,
    region,
    takenAt,
    windowDays: SCAN_WINDOW_DAYS,
    consoleStageTypes
  });
  const requests = metricRequests(facts);
  const metrics = await readMetrics({
    cloudWatch: clients.cloudWatch,
    requests,
    windowEnd: windowEndFor(takenAt),
    windowDays: SCAN_WINDOW_DAYS
  });
  if (metrics.unreadable.length) facts.unreadable.push(`${metrics.unreadable.length} of ${requests.length} metrics`);
  const catalog = await createSnapshotPriceSource(prices.snapshot).getPrices(priceProducts(facts));
  const snapshot = buildSnapshot({ facts, takenAt, metrics: metrics.series, prices: resolvePrices(catalog, region) });
  const ruleFindings = runCostRules(snapshot, rules);
  const before = stageCost(snapshot);

  let estimate: CostStageEstimate;
  let basis: EstimateBasis | null = null;
  let drifted = new Map<string, string[]>();
  if (deployed.state === 'unreadable') {
    estimate = { basis: 'unavailable', reason: deployed.reason };
  } else if (deployed.pricedDirectives.length) {
    estimate = {
      basis: 'unavailable',
      reason: `the deployed config sets ${deployed.pricedDirectives.join(', ')} with directives that cannot be resolved again`
    };
  } else {
    try {
      const priced = await estimateConfigPrice({ config: deployed.config, region, prices, sharedNetwork });
      basis = estimateBasis(priced.estimate);
      drifted = driftedResources(before.lines, basis);
      estimate = deployedConfigEstimate({
        summary: priced.summary,
        exactFixedUsd: exactFixedMonthlyUsd(basis),
        drifted,
        snapshot,
        before
      });
    } catch (error) {
      estimate = { basis: 'unavailable', reason: `the deployed config could not be priced (${errorName(error)})` };
    }
  }

  // Every finding's saving on the basis of the cost now, and never above it (see `@domain-services/cost/basis`).
  const findings = alignFindings({ findings: ruleFindings, lines: before.lines, basis, drifted });
  const scenario = stageScenario(snapshot, findings);

  const stage: CostStageResult = {
    stackName: snapshot.stackName,
    projectName: snapshot.projectName,
    stage: snapshot.stage,
    stageType: {
      type: snapshot.stageType.type,
      source: snapshot.stageType.source,
      decidedBy: stageTypeDecidedBy(snapshot)
    },
    estimate,
    savingUsd: scenario.applied.length ? scenario.before.totalUsd - scenario.after.totalUsd : null,
    applied: scenario.applied,
    findings,
    unreadable: snapshot.unreadable
  };
  return { stage, snapshot, findings, scenario, metricsRequested: requests.length };
};

export const commandCost = async (): Promise<CostAgentResultV1> => {
  const { args, region } = await initializeLocalReadOnlyAwsCommand();
  const agent = isAgentMode(args);
  if (!agent) {
    tuiManager.info(
      'This scan only reads. AWS bills the CloudWatch metrics it reads at $0.01 per 1,000, about 30 to 100 for a typical stage.'
    );
  }

  const clients = createCostScanClients();
  const sts = createReadOnlyClient(STSClient);
  const [identity, stacks, prices, consoleStageTypesOf] = await Promise.all([
    sts.send(new GetCallerIdentityCommand({})),
    listStacktapeStacks(clients, { stage: args.stage, projectName: args.projectName }),
    loadPriceSnapshot(),
    readConsoleStageTypes()
  ]);
  const takenAt = new Date();
  if (!agent && stacks.length) {
    tuiManager.info(
      `Scanning ${stacks.length} Stacktape stack${stacks.length === 1 ? '' : 's'} in ${region}: ${SCAN_WINDOW_DAYS} days of metrics.`
    );
  }

  const rules: RunCostRulesOptions = { supportsEdit: createConfigEditSupport() };
  let metricsRequested = 0;
  const stages: CostStageResult[] = [];
  // One stage at a time keeps the read rate well inside CloudWatch's and the describe APIs' throttling limits.
  for (const stack of stacks) {
    const scanned = await scanStage({
      clients,
      prices,
      stack,
      awsAccountId: identity.Account!,
      region,
      takenAt,
      consoleStageTypes: consoleStageTypesOf(stack.projectName),
      rules
    });
    metricsRequested += scanned.metricsRequested;
    stages.push(scanned.stage);
  }

  const result = buildCostResult({
    region,
    takenAt: takenAt.toISOString(),
    prices: {
      source: prices.origin,
      asOf: prices.snapshot.createdAt,
      ageDays: prices.ageDays,
      ...(prices.downloadProblem ? { downloadProblem: prices.downloadProblem } : {})
    },
    metricReads: {
      metrics: metricsRequested,
      estimatedCostUsd: Math.round(metricReadCostUsd(metricsRequested) * 10_000) / 10_000
    },
    stages
  });

  if (!agent) {
    tuiManager.printLines(
      formatCostReport(result, {
        bold: (text) => tuiManager.makeBold(text),
        color: (color, text) => tuiManager.colorize(color, text)
      })
    );
    tuiManager.info(
      `Read ${metricsRequested} metrics, about $${result.metricReads.estimatedCostUsd.toFixed(4)} at CloudWatch list price.`
    );
  }
  return result;
};
