import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { PricingClient } from '@aws-sdk/client-pricing';
import { runCostRules, type RunCostRulesOptions } from '@stacktape/cost/rules';
import { stageScenario } from '@stacktape/cost/scenario';
import {
  SCAN_WINDOW_DAYS,
  buildSnapshot,
  metricReadCostUsd,
  metricRequests,
  priceProducts,
  resolvePrices,
  windowEndFor
} from '@stacktape/cost/snapshot';
import { feeWhatIf } from '@domain-services/cost/fee';
import { awsPriceListSource, type CostPriceSource } from '@domain-services/cost/price-source';
import {
  buildCostResult,
  formatCostReport,
  stageResult,
  type CostAgentResultV1,
  type CostStageResult
} from '@domain-services/cost/report';
import {
  COST_SCAN_CLIENT_CLASSES,
  listStacktapeStacks,
  readMetrics,
  readStageFacts,
  type CostScanClients,
  type ScannedStack
} from '@domain-services/cost/stage-facts';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { isAgentMode } from '../_utils/agent-mode';
import { loadUserCredentials } from '../_utils/initialization';

/** The AWS Price List API answers in us-east-1 for every region's prices. */
const PRICE_LIST_REGION = 'us-east-1';

export const createCostScanClients = (): CostScanClients => {
  const create = awsSdkManager.createClient.bind(awsSdkManager);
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
    s3: create(classes.s3)
  };
};

/** Until `@stacktape/pricing` has a price snapshot for the CLI, prices come from the AWS Price List API. */
export const createCostPriceSource = (): CostPriceSource =>
  awsPriceListSource(awsSdkManager.createClient(PricingClient, { region: PRICE_LIST_REGION }));

/** One stage from its stack to its findings and repriced total. */
export const scanStage = async ({
  clients,
  priceSource,
  stack,
  awsAccountId,
  region,
  takenAt,
  rules
}: {
  clients: CostScanClients;
  priceSource: CostPriceSource;
  stack: ScannedStack;
  awsAccountId: string;
  region: string;
  takenAt: Date;
  rules?: RunCostRulesOptions;
}) => {
  const facts = await readStageFacts({ clients, stack, awsAccountId, region, takenAt, windowDays: SCAN_WINDOW_DAYS });
  const requests = metricRequests(facts);
  const metrics = await readMetrics({
    cloudWatch: clients.cloudWatch,
    requests,
    windowEnd: windowEndFor(takenAt),
    windowDays: SCAN_WINDOW_DAYS
  }).catch((error: unknown) => {
    facts.unreadable.push(`metrics: ${error instanceof Error ? error.name : 'error'}`);
    return {};
  });
  const prices = resolvePrices(await priceSource.getPrices(priceProducts(facts), region), region);
  const snapshot = buildSnapshot({ facts, takenAt, metrics, prices });
  const findings = runCostRules(snapshot, rules);
  const scenario = stageScenario(snapshot, findings);
  return { snapshot, findings, scenario, metricsRequested: requests.length };
};

export const commandCost = async (): Promise<CostAgentResultV1> => {
  const { args, region } = await loadUserCredentials();
  const agent = isAgentMode(args);
  if (!agent) {
    tuiManager.info(
      'This scan only reads. Reading CloudWatch metrics costs your AWS account $0.01 per 1,000 metrics, a few cents at most.'
    );
  }

  const clients = createCostScanClients();
  const priceSource = createCostPriceSource();
  const stacks = await listStacktapeStacks(clients, { stage: args.stage, projectName: args.projectName });
  const takenAt = new Date();
  const awsAccountId = globalStateManager.targetAwsAccount.awsAccountId;
  if (!agent && stacks.length) {
    tuiManager.info(
      `Scanning ${stacks.length} Stacktape stack${stacks.length === 1 ? '' : 's'} in ${region}: ${SCAN_WINDOW_DAYS} days of metrics.`
    );
  }

  let metricsRequested = 0;
  const stages: CostStageResult[] = [];
  // One stage at a time keeps the read rate well inside CloudWatch's and the describe APIs' throttling limits.
  for (const stack of stacks) {
    const scanned = await scanStage({ clients, priceSource, stack, awsAccountId, region, takenAt });
    metricsRequested += scanned.metricsRequested;
    stages.push(stageResult(scanned));
  }

  const beforeUsd = stages.reduce((sum, stage) => sum + stage.estimate.totalUsd, 0);
  const afterUsd = stages.reduce((sum, stage) => sum + stage.afterUsd, 0);
  const result = buildCostResult({
    region,
    takenAt: takenAt.toISOString(),
    prices: { origin: priceSource.origin, asOf: priceSource.pricesAsOf(), problem: priceSource.problem() },
    metricReads: {
      metrics: metricsRequested,
      estimatedCostUsd: Math.round(metricReadCostUsd(metricsRequested) * 10_000) / 10_000
    },
    stages,
    fee: feeWhatIf({ awsBeforeUsd: beforeUsd, awsAfterUsd: afterUsd })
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
