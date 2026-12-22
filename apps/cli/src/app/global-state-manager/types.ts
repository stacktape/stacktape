import type { StacktapeArgs, StacktapeCommand } from 'src/config/cli/types';
export type ConfigurableCliArgsDefaults = Partial<{
  [propName in keyof (typeof import('src/config/random'))['configurableGlobalDefaultCliArgs']]: string;
}>;

export type ConfigurableOtherDefaults = Partial<
  {
    [
      propName in Exclude<keyof (typeof import('src/config/random'))['configurableGlobalDefaultOtherProps'], 'apiKey'>
    ]: string;
  } & {
    /** Null after a logout. */
    apiKey: string | null;
  }
>;

export type GlobalStateUser = CurrentUserAndOrgDataResponse['user'];
export type GlobalStateOrganization = CurrentUserAndOrgDataResponse['organization'];
export type GlobalStateConnectedAwsAccount = CurrentUserAndOrgDataResponse['connectedAwsAccounts'][number];
export type GlobalStateProject = CurrentUserAndOrgDataResponse['projects'][number];

export type PersistedState = {
  /** Null until the first run on this machine saves one. */
  systemId: string | null;
  cliArgsDefaults: ConfigurableCliArgsDefaults;
  otherDefaults: ConfigurableOtherDefaults;
  authentication?: {
    /** API keys are scoped to the control-plane endpoint that issued them. */
    apiKeysByEndpoint?: Record<string, string>;
  };
  /** The newest version of the notice about anonymous usage telemetry shown on this machine (`TELEMETRY_NOTICE_VERSION`). */
  telemetryNoticeVersion?: number;
  /** The Console users this install's ID was linked to in telemetry, so each is linked once. */
  telemetryLinkedUserIds?: string[];
  /** One of Stacktape's own machines: a run here once had `STP_TELEMETRY_INTERNAL=1`. */
  internalMachine?: boolean;
};

import type { CurrentUserAndOrgDataResponse } from '@stacktape/console-api/api-key';
import type { StacktapeConfig } from '@stacktape/config';

export type RunCommandOptions = {
  commands: StacktapeCommand[];
  args: StacktapeArgs;
  config?: StacktapeConfig;
  additionalArgs?: Record<string, string | boolean>;
  /** Warnings about Stacktape 3 spellings in the arguments, printed once output is configured. */
  warnings?: string[];
};
