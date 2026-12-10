/**
 * What one init session reports home, and the rule that decides what may be in it.
 *
 * The rule: **categories and counts, never content.** A framework name like `rails` is a label our
 * own pipeline assigned; a service called `orders-api` is the user's. The first kind teaches us
 * where generation succeeds and dies — which frameworks fail, whether the repair loop earns its
 * keep, how far people get before they stop — and the second kind is none of our business. Nothing
 * here may carry a name, a path, a quote, or a line of anyone's repository.
 *
 * Opt-out, the rules without an account and transport belong to the existing CLI telemetry
 * (`STP_DISABLE_TELEMETRY`, `telemetry-allowlist.ts`, PostHog with the shared sanitiser); this module
 * only shapes the event. It never throws: a session summary that cannot be sent is dropped.
 */

import { ANALYTICS_EVENTS, type ProductAnalyticsEventMap } from '@stacktape/analytics/events';
import { globalStateManager } from '@application-services/global-state-manager';
import { captureTelemetryEvent } from '@utils/telemetry';
import type { StacktapeAccount } from './deploy/stacktape-account';
import type { WizardState } from './server/wizard-server';

type InitCompleted = ProductAnalyticsEventMap[typeof ANALYTICS_EVENTS.initCompleted];

/** How far the session got, which is the single most useful thing to know about it. */
const reachedFrom = (state: WizardState): InitCompleted['reached'] | undefined => {
  if (state.deployment?.status === 'succeeded') return 'deployed';
  if (state.deployment !== undefined) return 'deploy_failed';
  if (state.configFile !== undefined) return 'written';
  if (state.composition !== undefined) return 'reviewed';
  if (state.facts !== undefined) return 'analysed';
  // Nothing ran. A session someone opened and closed is not an outcome worth a row.
  return undefined;
};

type StateFacts = {
  services?: Array<{ framework?: string; language?: string }>;
  dependencies?: Array<{ kind: string }>;
  decisions?: Array<{ id: string }>;
  existingDeployments?: Array<{ tool: string }>;
};

type StateComposition = {
  resources?: Record<string, { type: string }>;
  gaps?: unknown[];
};

/**
 * The event for one finished session, or undefined when there is nothing worth reporting.
 *
 * `analysisDurationMs` comes from the caller because only it saw both ends of the run.
 */
export const initTelemetryEvent = (
  state: WizardState,
  {
    presentation,
    analysisDurationMs,
    deployDurationMs,
    agentSkipped
  }: {
    presentation: 'browser' | 'terminal';
    analysisDurationMs?: number;
    deployDurationMs?: number;
    agentSkipped?: boolean;
  }
): InitCompleted | undefined => {
  const reached = reachedFrom(state);
  if (reached === undefined) return undefined;

  const facts = (state.facts ?? {}) as StateFacts;
  const composition = (state.composition ?? {}) as StateComposition;
  const services = facts.services ?? [];
  const preferences = state.preferences;
  const recommendedPreferences = state.recommendedPreferences;
  const preferencesChanged =
    preferences === undefined || recommendedPreferences === undefined
      ? 0
      : (Object.keys(preferences) as Array<keyof typeof preferences>).filter(
          (key) => preferences[key] !== recommendedPreferences[key]
        ).length;

  return {
    presentation,
    agent: state.choice?.agentId ?? 'none',
    mode: state.mode ?? 'custom',
    capacity: preferences?.capacity ?? null,
    availability: preferences?.availability ?? null,
    data_protection: preferences?.dataProtection ?? null,
    database_access: preferences?.databaseAccess ?? null,
    reached,
    // Labels the pipeline itself assigned — `rails`, `django` — never names from the repository.
    frameworks: [...new Set(services.map((service) => service.framework ?? service.language ?? 'unknown'))],
    dependency_kinds: [...new Set((facts.dependencies ?? []).map((dependency) => dependency.kind))],
    resource_types: [...new Set(Object.values(composition.resources ?? {}).map((resource) => resource.type))],
    service_count: services.length,
    decision_count: (facts.decisions ?? []).length,
    decisions_changed: Object.keys(state.answers ?? {}).length,
    preferences_changed: preferencesChanged,
    gap_count: (composition.gaps ?? []).length,
    analysis_duration_ms: analysisDurationMs ?? null,
    deploy_duration_ms: deployDurationMs ?? null,
    repairs: (state.deployment?.repairs ?? []).map((repair) => repair.applied),
    ...(state.deployment !== undefined && state.deployment.status !== 'succeeded' && state.deployment.outcome
      ? { deploy_error_code: state.deployment.outcome.code }
      : {}),
    existing_deployment_tools: (facts.existingDeployments ?? []).map((deployment) => deployment.tool),
    ...(agentSkipped === true ? { agent_skipped: true } : {})
  };
};

/**
 * Reports the rest of this process's telemetry as the signed-in person. A wizard learns who that is from a child
 * process, and can be signed in to while it runs.
 */
export const reportTelemetryAs = ({ signedIn, userId, organizationId }: StacktapeAccount): void => {
  globalStateManager.telemetryReporter =
    signedIn && userId !== undefined
      ? { userId, ...(organizationId === undefined ? {} : { organizationId }) }
      : undefined;
};

/** What the sign-up box of the wizard reports: which screen it was on, and how someone signed in there. */
export type InitAccountEvent = {
  [
    Name in
      | typeof ANALYTICS_EVENTS.initAccountBoxShown
      | typeof ANALYTICS_EVENTS.initAccountSignedUp
      | typeof ANALYTICS_EVENTS.initAccountSignedIn
      | typeof ANALYTICS_EVENTS.initDeployStartedWithoutAccount
  ]: {
    name: Name;
    properties: ProductAnalyticsEventMap[Name];
  };
}[
  | typeof ANALYTICS_EVENTS.initAccountBoxShown
  | typeof ANALYTICS_EVENTS.initAccountSignedUp
  | typeof ANALYTICS_EVENTS.initAccountSignedIn
  | typeof ANALYTICS_EVENTS.initDeployStartedWithoutAccount];

export const reportInitAccountEvent = ({ name, properties }: InitAccountEvent): void => {
  void captureTelemetryEvent(name, properties).catch(() => {});
};

/** Send the session summary, if there is one. Fire-and-forget by design. */
export const reportInitTelemetry = async (
  state: WizardState,
  context: {
    presentation: 'browser' | 'terminal';
    analysisDurationMs?: number;
    deployDurationMs?: number;
    agentSkipped?: boolean;
  }
): Promise<void> => {
  try {
    const event = initTelemetryEvent(state, context);
    if (event === undefined) return;
    // Ctrl+C ends most sessions, and that ends the CLI's whole process tree, a detached sender included.
    await captureTelemetryEvent(
      ANALYTICS_EVENTS.initCompleted,
      { ...event, invocation_id: globalStateManager.invocationId },
      { waitForDelivery: true }
    );
  } catch {
    // Telemetry must never make init fail, hang, or say anything.
  }
};
