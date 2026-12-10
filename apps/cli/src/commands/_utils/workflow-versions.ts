import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { WorkflowVersions } from '@stacktape/console-api/api-key';
import { recordWorkflowVersions } from '@application-services/stacktape-trpc-api-manager/operation-recording';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { processConcurrently } from '@utils/misc';

/**
 * Which deploy published the code of a durable workflow's run. The Console shows it on the run page from its own
 * records: each operation that moves a workflow's `stp-live` alias reports the version the alias serves now. The alias
 * is read with `GetAlias`, which returns no environment values, and only the function name and version leave the CLI.
 */

/** Function name → version its `stp-live` alias serves, or `null` while it has none (a workflow this deploy adds). */
export type AliasVersions = Map<string, string | null>;

type AliasReader = Pick<typeof awsSdkManager.lambda, 'getAliasVersion'>;

/** The durable workflows a template deploys: functions with a `DurableConfig`, by their function names. */
export const workflowFunctionNamesOf = (template: CloudFormationTemplate) =>
  Object.values(template.Resources ?? {}).flatMap((resource) => {
    const properties = resource.Properties as { DurableConfig?: unknown; FunctionName?: unknown } | undefined;
    return resource.Type === 'AWS::Lambda::Function' &&
      properties?.DurableConfig &&
      typeof properties.FunctionName === 'string'
      ? [properties.FunctionName]
      : [];
  });

/** The version each workflow's alias serves now. A workflow whose alias cannot be read is left out. */
export const readWorkflowAliasVersions = async (
  functionNames: string[],
  lambda: AliasReader = awsSdkManager.lambda
): Promise<AliasVersions> => {
  const versions: AliasVersions = new Map();
  await processConcurrently(
    functionNames.map((functionName) => async () => {
      try {
        versions.set(
          functionName,
          await lambda.getAliasVersion({
            lambdaResourceName: functionName,
            aliasName: awsResourceNames.lambdaStpAlias()
          })
        );
      } catch (error) {
        tuiManager.debug(`Could not read which version durable workflow ${functionName} serves: ${error}`);
      }
    }),
    10
  );
  return versions;
};

/**
 * The versions an operation published: the workflows whose alias serves another numbered version than before it.
 * A workflow read before but not after, or whose alias did not move (unchanged code, or a deploy that rolled back), is
 * left out: its version came from an earlier operation.
 */
export const publishedWorkflowVersions = (before: AliasVersions, after: AliasVersions): WorkflowVersions =>
  [...after].flatMap(([functionName, version]) =>
    before.has(functionName) && version && /^\d+$/.test(version) && before.get(functionName) !== version
      ? [{ functionName, version }]
      : []
  );

/**
 * Reads the workflows' aliases before an operation switches code. Returns nothing without the Console or without
 * workflows, so `recordPublishedWorkflowVersions` then does nothing.
 */
export const readWorkflowVersionsBeforeSwitch = async (
  template: CloudFormationTemplate,
  lambda?: AliasReader
): Promise<AliasVersions | undefined> => {
  if (globalStateManager.isAccountFree) return undefined;
  const functionNames = workflowFunctionNamesOf(template);
  return functionNames.length ? readWorkflowAliasVersions(functionNames, lambda) : undefined;
};

/**
 * Reports the versions this operation published on its stack operation. Call it whether or not the operation
 * succeeded: a failed fast deploy can have moved some aliases. It never throws.
 */
export const recordPublishedWorkflowVersions = async (before: AliasVersions | undefined, lambda?: AliasReader) => {
  if (!before?.size) return;
  try {
    const versions = publishedWorkflowVersions(before, await readWorkflowAliasVersions([...before.keys()], lambda));
    if (versions.length) await recordWorkflowVersions(versions);
  } catch (error) {
    tuiManager.warn(
      `The Stacktape Console could not record which workflow versions this deploy published, so its run pages show only the version number: ${error}`
    );
  }
};
