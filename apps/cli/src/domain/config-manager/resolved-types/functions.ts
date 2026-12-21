import type { HelperLambdaPackaging } from '@domain-services/packaging-manager/types';
import type { StacktapeFeature } from '@helper-lambdas/stage-runtime/contracts';
import type { AstroWeb } from '@stacktape/config/astro-web';
import type { BatchJob } from '@stacktape/config/batch-jobs';
import type { CustomResourceDefinition } from '@stacktape/config/custom-resources';
import type { DeploymentScript } from '@stacktape/config/deployment-script';
import type { DurableWorkflow } from '@stacktape/config/durable-workflows';
import type { LambdaFunction, LambdaFunctionProps } from '@stacktape/config/functions';
import type { DurableWorkflowAlarm } from '@stacktape/config/alarms';
import type { NextjsWeb } from '@stacktape/config/nextjs-web';
import type { NuxtWeb } from '@stacktape/config/nuxt-web';
import type { LambdaRuntime } from '@stacktape/config/primitives';
import type { RemixWeb } from '@stacktape/config/remix-web';
import type { SolidStartWeb } from '@stacktape/config/solidstart-web';
import type { SvelteKitWeb } from '@stacktape/config/sveltekit-web';
import type { TanStackWeb } from '@stacktape/config/tanstack-web';
import type { ResolvedEnvironmentVar, ResolvedIamRoleStatement } from './shared';

export type StpLambdaFunction = Omit<LambdaFunctionProps, 'alarms' | 'environment' | 'iamRoleStatements'> & {
  environment?: ResolvedEnvironmentVar[];
  iamRoleStatements?: ResolvedIamRoleStatement[];
  /** A function's alarms, or a durable workflow's, which also watch its runs. */
  alarms?: DurableWorkflowAlarm[];
  name: string;
  type: LambdaFunction['type'];
  configParentResourceType:
    | BatchJob['type']
    | LambdaFunction['type']
    | CustomResourceDefinition['type']
    | DeploymentScript['type']
    | DurableWorkflow['type']
    | NextjsWeb['type']
    | AstroWeb['type']
    | NuxtWeb['type']
    | SvelteKitWeb['type']
    | SolidStartWeb['type']
    | TanStackWeb['type']
    | RemixWeb['type'];
  nameChain: string[];
  handler: string;
  cfLogicalName: string;
  artifactName: string;
  resourceName: string;
  aliasLogicalName?: string;
  /**
   * Set only on the function of a durable workflow (`configManager.durableWorkflowFunctions`). The function is created
   * with `DurableConfig` and is always invoked through its `stp-live` alias.
   */
  durableConfig?: { runTimeout: number; historyRetentionDays: number };
  /**
   * Set only on a workflow Stacktape adds itself for a feature that acts inside the stack (`internalWorkflowFunctions`).
   * It gets no alarms, and its stack info entry carries the feature's name.
   */
  stacktapeFeature?: StacktapeFeature;
};
export type StpHelperLambdaFunction = Omit<StpLambdaFunction, 'packaging'> & {
  packaging: HelperLambdaPackaging;
  artifactPath: string;
  runtime: LambdaRuntime;
};
