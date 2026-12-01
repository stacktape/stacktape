import { stageCostLines } from './cost-lines';
import type { Finding } from './findings';
import {
  nonProductionContainerOnDemand,
  oversizedEcsEc2Instance,
  oversizedFargateService,
  x86MayRunOnArm64
} from './rules/containers';
import {
  auroraServerlessV2Candidate,
  nonProductionMultiAzDatabase,
  oversizedDatabase,
  previewDatabaseDeletionProtection
} from './rules/databases';
import type { ConfigEditProbe, CostRule, RuleDescription } from './rules/rule';
import {
  loadBalancerNoRequests,
  logRetentionLong,
  natGatewayLowTraffic,
  nonProductionAlwaysOn,
  previewStageStale
} from './rules/stage';
import type { StageSnapshot } from './snapshot';

const RULES: readonly CostRule[] = [
  nonProductionAlwaysOn,
  oversizedFargateService,
  oversizedEcsEc2Instance,
  oversizedDatabase,
  auroraServerlessV2Candidate,
  nonProductionContainerOnDemand,
  natGatewayLowTraffic,
  nonProductionMultiAzDatabase,
  logRetentionLong,
  x86MayRunOnArm64,
  loadBalancerNoRequests,
  previewStageStale,
  previewDatabaseDeletionProtection
];

export type { ConfigEditProbe, RuleDescription };

/** What every rule reads, how much history it needs, when it prices, when it only investigates and when it is silent. */
export const COST_RULES: readonly RuleDescription[] = RULES.map(({ run: _run, ...description }) => description);

export type RunCostRulesOptions = {
  /**
   * Lowers every rule's history minimum. Only for qualification runs against a stack created minutes ago; a normal
   * scan never sets it, because a rule with too little history must stay silent.
   */
  minimumDaysOverride?: number;
  /**
   * Whether the config this scan's caller works with accepts an option. Decide it from the installed config schema, so
   * a feature that is not released yet offers no edit and no figure, and switches on by itself once it is. Without it,
   * every option counts as not accepted.
   */
  supportsEdit?: (probe: ConfigEditProbe) => boolean;
};

/**
 * Every finding for one stage, largest saving first, then investigations. Rules are pure and see only the snapshot.
 * A rule that throws is a bug: it fails the scan instead of silently dropping findings.
 */
export const runCostRules = (snapshot: StageSnapshot, options: RunCostRulesOptions = {}): Finding[] => {
  const priced = stageCostLines(snapshot);
  const findings = RULES.flatMap((rule) =>
    rule.run({
      snapshot,
      priced,
      minimumDays: options.minimumDaysOverride ?? rule.minimumDays,
      supportsEdit: options.supportsEdit ?? (() => false)
    })
  );
  return findings.toSorted(
    (a, b) =>
      (b.monthlySavingUsd ?? -1) - (a.monthlySavingUsd ?? -1) ||
      Number(a.kind === 'investigate') - Number(b.kind === 'investigate') ||
      a.key.localeCompare(b.key)
  );
};
