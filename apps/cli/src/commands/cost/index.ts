import { globalStateManager } from '@application-services/global-state-manager';
import { stacktapeTrpcApiManager } from '@application-services/stacktape-trpc-api-manager';
import { tuiManager } from '@application-services/tui-manager';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import type { CostRulesAnswer, CostRulesInput } from '@stacktape/cost/rules-contract';
import { SCAN_WINDOW_DAYS, metricReadCostUsd } from '@stacktape/cost/snapshot';
import type { ScannedStack } from '@stacktape/cost/stage-reads';
import { scanStage as scanStageWith } from '@stacktape/cost/stage-scan';
import { createSnapshotPriceSource } from '@stacktape/pricing/source';
import { estimateConfigPrice } from '@domain-services/price-estimate/estimate';
import { createConfigEditSupport } from '@domain-services/cost/config-options';
import { readOnlyGuard } from '@domain-services/cost/read-only-guard';
import { withResizePause } from '@domain-services/cost/resize-pause';
import { checkStageSavings, savingsNotCheckedError } from '@domain-services/cost/savings-check';
import { createResizeRdsApi } from '@domain-services/database-resize/rds-api';
import { feeFromPlan } from '@domain-services/cost/fee';
import {
  buildCostResult,
  buildTotals,
  costFee,
  formatCostReport,
  stageTypeDecidedBy,
  type CostAgentResultV1,
  type CostStageResult
} from '@domain-services/cost/report';
import {
  COST_SCAN_CLIENT_CLASSES,
  consoleStageTypesFor,
  costScanSend,
  decideStageTypeWithMark,
  listStacktapeStacks,
  readDeployedConfig,
  type ConsoleStageTypes,
  type CostScanClients
} from '@domain-services/cost/stage-facts';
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
 * The signed-in organization, read before anything in AWS: its stages' types and its connected accounts. Without it
 * the rules cannot run either, so a failed read ends the command.
 */
const readOrganization = async () => {
  try {
    await stacktapeTrpcApiManager.init({ apiKey: globalStateManager.apiKey });
    const data = await stacktapeTrpcApiManager.apiClient.currentUserAndOrgData();
    globalStateManager.setCurrentUserAndOrgData(data);
    return data;
  } catch (error) {
    throw savingsNotCheckedError(error);
  }
};

/**
 * What the organization's plan says about the fee for this scan: the Console's estimate on last month's
 * reported spend, applied only when the scanned AWS account is connected to the organization. Null (the what-if is
 * shown) when the Console cannot answer, for example for a member who may not see billing.
 */
const readPlanFee = async ({
  organizationId,
  awsAccountId,
  monthlySavingUsd
}: {
  organizationId: string;
  awsAccountId: string;
  monthlySavingUsd: number;
}) => {
  try {
    return feeFromPlan(
      await stacktapeTrpcApiManager.apiClient.organizationFeePlan({ organizationId, awsAccountId, monthlySavingUsd }),
      awsAccountId
    );
  } catch {
    return null;
  }
};

/**
 * One stage from its stack to its findings and repriced total, with `@stacktape/cost`'s scan, as the Console runs it.
 * `runRules` judges what the scan read; a change stays only when `supportsEdit`, this CLI's config schema, accepts it.
 */
export const scanStage = async ({
  clients,
  prices,
  stack,
  awsAccountId,
  region,
  takenAt,
  consoleStageTypes,
  runRules,
  supportsEdit
}: {
  clients: CostScanClients;
  prices: LoadedPriceSnapshot;
  stack: ScannedStack;
  awsAccountId: string;
  region: string;
  takenAt: Date;
  consoleStageTypes: ConsoleStageTypes;
  runRules: (input: CostRulesInput) => Promise<CostRulesAnswer>;
  supportsEdit: ReturnType<typeof createConfigEditSupport>;
}) => {
  const send = costScanSend(clients);
  const deployed = await readDeployedConfig(send, stack);
  const scanned = await scanStageWith({
    send,
    priceSource: createSnapshotPriceSource(prices.snapshot),
    estimator: ({ config, region: estimateRegion, sharedNetwork, ioOptimizedDatabases }) =>
      estimateConfigPrice({ config, region: estimateRegion, prices, sharedNetwork, ioOptimizedDatabases }),
    stack,
    awsAccountId,
    region,
    takenAt,
    stageType: await decideStageTypeWithMark({ send, stack, deployed, console: consoleStageTypes }),
    deployed,
    runRules,
    supportsEdit
  });
  const { snapshot, scenario } = scanned;
  // Words only: whether each priced database move can happen with a short pause.
  const findings = await withResizePause(scanned.findings, createResizeRdsApi(clients.rds));
  const stage: CostStageResult = {
    stackName: snapshot.stackName,
    projectName: snapshot.projectName,
    stage: snapshot.stage,
    stageType: {
      type: snapshot.stageType.type,
      source: snapshot.stageType.source,
      decidedBy: stageTypeDecidedBy(snapshot)
    },
    estimate: scanned.estimate,
    savingUsd: scanned.savingUsd,
    applied: scenario.applied,
    findings,
    unreadable: snapshot.unreadable,
    notCheckedYet: scanned.tooLittleHistory
  };
  return { stage, snapshot, findings, scenario, metricsRequested: scanned.metricsRequested };
};

export const commandCost = async (): Promise<CostAgentResultV1> => {
  const organization = await readOrganization();
  const { args, region } = await initializeLocalReadOnlyAwsCommand();
  const agent = isAgentMode(args);
  if (!agent) {
    tuiManager.info(
      'This scan only reads. AWS bills the CloudWatch metrics it reads at $0.01 per 1,000, about 30 to 100 for a typical stage.'
    );
  }

  const clients = createCostScanClients();
  const sts = createReadOnlyClient(STSClient);
  const [identity, stacks, prices] = await Promise.all([
    sts.send(new GetCallerIdentityCommand({})),
    listStacktapeStacks(clients, { stage: args.stage, projectName: args.projectName }),
    loadPriceSnapshot()
  ]);
  const takenAt = new Date();
  if (!agent && stacks.length) {
    tuiManager.info(
      `Scanning ${stacks.length} Stacktape stack${stacks.length === 1 ? '' : 's'} in ${region}: ${SCAN_WINDOW_DAYS} days of metrics.`
    );
  }

  const awsAccountId = identity.Account!;
  const supportsEdit = createConfigEditSupport();
  let metricsRequested = 0;
  const stages: CostStageResult[] = [];
  // One stage at a time keeps the read rate well inside CloudWatch's and the describe APIs' throttling limits.
  for (const stack of stacks) {
    const scanned = await scanStage({
      clients,
      prices,
      stack,
      awsAccountId,
      region,
      takenAt,
      consoleStageTypes: consoleStageTypesFor({ data: organization, projectName: stack.projectName, awsAccountId }),
      runRules: checkStageSavings,
      supportsEdit
    });
    metricsRequested += scanned.metricsRequested;
    stages.push(scanned.stage);
  }

  const totals = buildTotals(stages);
  const result = buildCostResult({
    // Only a total that gets a fee line asks the Console about the plan.
    planFee:
      costFee(totals).kind === 'withheld'
        ? null
        : await readPlanFee({
            organizationId: organization.organization.id,
            awsAccountId,
            monthlySavingUsd: totals.savingUsd
          }),
    region,
    takenAt: takenAt.toISOString(),
    prices: { asOf: prices.snapshot.createdAt },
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
