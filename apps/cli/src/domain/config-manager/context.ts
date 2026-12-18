import type { SecurityScanningLevel } from '@stacktape/console-api/security';
import type { StageType } from '@stacktape/console-api/stages';
import type { StackContext } from '@domain-services/stack-context';
import type { HelperLambdaDetails } from '@utils/helper-lambdas';
import type { ConfigResolverContext } from './config-resolver';
import type { PreviewContext } from './utils/preview-defaults';

/** What the Console checks for deploys into the target AWS account, as it reported it for this session. */
export type SecurityScanningAccount = Readonly<{
  name: string;
  /** Absent from an older Console: scanning then follows the config file alone. */
  securityScanning?: SecurityScanningLevel;
}>;

export type SecurityScanningContext = Readonly<{
  /** Read only when the policy is needed: the target account may not be resolved yet when the context is built. */
  awsAccount?: () => SecurityScanningAccount | undefined;
}>;

/** Inputs captured by the command composition layer before configuration normalization begins. */
export type ConfigManagerInitContext = Readonly<{
  helperLambdaDetails: HelperLambdaDetails;
  /**
   * The type chosen when this stage was created in the Stacktape Console. Absent when the command did not load
   * organization data (a plain `validate`) or the stage has none; the stage name then decides.
   */
  consoleStageType?: () => StageType | undefined;
  /** The type the config of the stage's last successful deploy declared. Absent under the same conditions. */
  deployedStageType?: () => StageType | undefined;
  /** Absent when the command never loaded organization data; scanning then follows the config file alone. */
  securityScanning?: SecurityScanningContext;
  resolver: ConfigResolverContext;
  stack: StackContext;
  /**
   * False when the command runs without a Stacktape API key. Console features in the config then fail validation, and
   * the stack gets nothing that reports to the Console. Absent means connected.
   */
  consoleConnected?: boolean;
  /**
   * The permissions boundary every IAM role in the target account must carry, for an account connected with deploy
   * limits. The service Lambda gets it for the roles it creates; absent leaves the stack as without limits.
   */
  permissionsBoundaryArn?: string;
  /** Set when whoever runs the command marks it as a preview deploy (`--preview`, `STACKTAPE_PREVIEW`). */
  preview?: PreviewContext;
}>;
