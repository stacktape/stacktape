import { z } from 'zod';

/**
 * The Console API's AWS-identity surface: procedures a deployed Stacktape stack calls on behalf of the AWS
 * account it runs in.
 *
 * Callers prove who they are with a presigned STS `GetCallerIdentity` request rather than a Stacktape
 * credential, and the server accepts them only from an AWS account that is connected to an organization.
 */

export const validateCertificateInputSchema = z.object({
  certificateArn: z.string(),
  version: z.number()
});

export const defaultDomainDnsRecordInputSchema = z.object({
  domainName: z.string(),
  stackName: z.string(),
  region: z.string(),
  targetInfo: z.object({ hostedZoneId: z.string(), domainName: z.string() }),
  version: z.number()
});

export const reportAlarmEventInputSchema = z.object({
  sourceEventId: z.string().min(1).optional(),
  type: z.enum(['ALARM_TRIGGERED', 'ALARM_RESOLVED']),
  alarmName: z.string(),
  project: z.string(),
  stage: z.string(),
  region: z.string(),
  title: z.string(),
  sourceConfigName: z.string().optional(),
  // The config-side trigger type of the alarm ("lambda-error-rate", "synthetic-test-failure", ...).
  // Optional: alarms deployed before this field existed report without it and classify generically.
  triggerType: z.string().optional(),
  channels: z.array(
    z.object({
      id: z.string().optional(),
      name: z.string(),
      type: z.enum(['slack', 'slack_app', 'ms_teams', 'e_mail', 'discord', 'webhook', 'console-channel']),
      properties: z.unknown()
    })
  ),
  details: z.record(z.string(), z.unknown()).optional(),
  /**
   * The alarm Lambda read the stage's live state record and sends only what fired while the stage was awake (CLI 4.1
   * and later). The Console then applies no sleep check of its own, because its copy of that state can be minutes old.
   */
  sleepChecked: z.boolean().optional()
});

/** The most occurrences one aggregated report may carry; the detector caps at this so a larger storm still counts. */
export const MAX_ISSUE_OCCURRENCE_WEIGHT = 100_000;

export const reportIssueEventInputSchema = z.object({
  fingerprint: z.string(),
  /** Bounded so a runaway line cannot make the Console scrub megabytes; the detector sends far less. */
  errorMessage: z.string().max(4000),
  errorType: z.string(),
  stackTrace: z.array(
    z.object({
      function: z.string(),
      file: z.string(),
      line: z.number(),
      column: z.number()
    })
  ),
  functionName: z.string().optional(),
  logGroup: z.string().optional(),
  requestId: z.string().optional(),
  project: z.string(),
  stage: z.string(),
  region: z.string(),
  rawLog: z.string().max(20_000).optional(),
  /** How many occurrences this event stands for: the detector sends one event per distinct error per log batch. */
  occurrenceWeight: z.number().int().min(1).max(MAX_ISSUE_OCCURRENCE_WEIGHT).optional(),
  /**
   * When the Lambda execution environment that logged the error started (the first event of its log stream), in epoch
   * milliseconds. An environment runs the code that was current when it started, so this picks the source maps.
   */
  environmentStartedAt: z.number().int().positive().optional(),
  /**
   * The function version the failing execution environment ran, from its log stream name (`[$LATEST]` or `[5]`). A
   * published version picks the maps recorded for that version instead of going by `environmentStartedAt`.
   */
  executedVersion: z.string().max(64).optional()
});

export const reportUptimeResultsInputSchema = z.object({
  proberRegion: z.string().min(1),
  results: z
    .array(
      z.object({
        project: z.string().min(1),
        stage: z.string().min(1),
        checkName: z.string().min(1),
        /** Content-hash revision of the check definition; the server drops results from stale revisions. */
        revision: z.string().min(1),
        /** Minute-truncated ISO timestamp of the EventBridge tick that scheduled this probe. */
        scheduledTick: z.string().datetime(),
        /** 0 for the on-the-minute probe, 1 for the +30s probe of 30-second checks. */
        probeOrdinal: z.number().int().min(0).max(1),
        status: z.enum(['up', 'down']),
        /**
         * The answer came from the waker of a sleeping or waking stage (`x-stacktape-stage`). The Console counts it
         * neither as a failure nor as a success. A Console from before this field drops it and counts the `status`.
         */
        stageAsleep: z.boolean().optional(),
        httpStatus: z.number().int().optional(),
        latencyMs: z.number().min(0).optional(),
        timings: z
          .object({
            dnsMs: z.number().min(0).optional(),
            connectMs: z.number().min(0).optional(),
            tlsMs: z.number().min(0).optional(),
            ttfbMs: z.number().min(0).optional()
          })
          .optional(),
        failureReason: z.string().max(500).optional(),
        certExpiresAt: z.string().optional()
      })
    )
    .max(500)
});

/**
 * The stage check's report of a stage's Stacktape-owned workflows (sleep, database resize, spend stops): which workflows
 * the stack has, and its state record as the check read it. The Console keeps only the fields its pages show. Sent when
 * the record changed, and at least hourly.
 */
export const reportStageFeatureStateInputSchema = z.object({
  stackName: z.string().min(1).max(128),
  region: z.string().min(1).max(32),
  /** When the check read the state record (ISO). An older report never replaces a newer one. */
  readAt: z.string().max(40),
  workflows: z.array(z.object({ feature: z.string().min(1).max(40), functionName: z.string().min(1).max(64) })).max(10),
  /**
   * The state record without what a sleep changed (`before`) and what only the workflows use. Null when the record is
   * missing or cannot be read, with `recordProblem` saying which.
   */
  record: z.record(z.string(), z.unknown()).nullable(),
  recordProblem: z.enum(['missing', 'unreadable']).optional()
});

export type ValidateCertificateParams = z.input<typeof validateCertificateInputSchema>;
export type UpsertDefaultDomainDnsRecordParams = z.input<typeof defaultDomainDnsRecordInputSchema>;
export type DeleteDefaultDomainDnsRecordParams = z.input<typeof defaultDomainDnsRecordInputSchema>;
export type ReportAlarmEventParams = z.input<typeof reportAlarmEventInputSchema>;
export type ReportIssueEventParams = z.input<typeof reportIssueEventInputSchema>;
export type ReportUptimeResultsParams = z.input<typeof reportUptimeResultsInputSchema>;
export type ReportStageFeatureStateParams = z.input<typeof reportStageFeatureStateInputSchema>;

/**
 * The id of the issue the report was recorded against, or null when the reporting organization has issue
 * monitoring switched off for that project or stage. Clients report and move on either way.
 */
export type ReportIssueEventResponse = string | null;

/** The procedures a verified AWS identity may call, and nothing else. */
export type AwsIdentityTrpcClient = {
  validateCertificate: {
    mutate: (args: ValidateCertificateParams) => Promise<void>;
  };
  upsertDefaultDomainDnsRecord: {
    mutate: (args: UpsertDefaultDomainDnsRecordParams) => Promise<void>;
  };
  deleteDefaultDomainDnsRecord: {
    mutate: (args: DeleteDefaultDomainDnsRecordParams) => Promise<void>;
  };
  reportAlarmEvent: {
    mutate: (args: ReportAlarmEventParams) => Promise<string>;
  };
  reportIssueEvent: {
    mutate: (args: ReportIssueEventParams) => Promise<ReportIssueEventResponse>;
  };
  reportUptimeResults: {
    mutate: (args: ReportUptimeResultsParams) => Promise<void>;
  };
  reportStageFeatureState: {
    mutate: (args: ReportStageFeatureStateParams) => Promise<void>;
  };
};
