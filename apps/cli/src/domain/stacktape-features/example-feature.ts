import { EXAMPLE_SETTINGS_FIELDS, type ExampleFeatureSettings } from '@helper-lambdas/exampleInternalWorkflow/contract';
import { CliError } from '@utils/errors';
import type { StacktapeFeatureDefinition } from './definitions';
import { allowOnResourcesTaggedWithStack, allowOnStackResources, stackResource } from './role-statements';

/**
 * The example feature: the smallest feature that uses every part of the foundation. It exists for tests and for the
 * foundation's real-AWS scenario. It is on only when this variable is set, which nothing but those tests does.
 */
export const EXAMPLE_FEATURE_ENV = 'STP_INTERNAL_EXAMPLE_FEATURE';
/** Test only: the name of the function to tag, instead of the stack's first function. */
export const EXAMPLE_TARGET_FUNCTION_ENV = 'STP_INTERNAL_EXAMPLE_TARGET_FUNCTION';
/** Test only: see `ExampleFeatureSettings`. */
export const EXAMPLE_HOLD_SECONDS_ENV = 'STP_INTERNAL_EXAMPLE_HOLD_SECONDS';
export const EXAMPLE_LINGER_SECONDS_ENV = 'STP_INTERNAL_EXAMPLE_LINGER_SECONDS';

const secondsFrom = (name: string) => {
  const seconds = Number(process.env[name]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : undefined;
};

export const exampleFeature: StacktapeFeatureDefinition = {
  feature: 'example',
  settingsFields: EXAMPLE_SETTINGS_FIELDS,
  settings: ({ config, stack }) => {
    if (process.env[EXAMPLE_FEATURE_ENV] !== '1') return undefined;
    const [ownFunction] = config.functions;
    if (!ownFunction) {
      throw new CliError({
        category: 'CONFIG_VALIDATION',
        code: 'CONFIG_EXAMPLE_FEATURE_NEEDS_FUNCTION',
        message: 'The example feature tags a function of the stack, and this config has none.',
        hints: `Add a function, or unset ${EXAMPLE_FEATURE_ENV}. The example feature exists only for Stacktape's own tests.`
      });
    }
    const { region, accountId } = stack;
    const functionName = process.env[EXAMPLE_TARGET_FUNCTION_ENV] || ownFunction.resourceName;
    const holdSeconds = secondsFrom(EXAMPLE_HOLD_SECONDS_ENV);
    const lingerSeconds = secondsFrom(EXAMPLE_LINGER_SECONDS_ENV);
    const settings: ExampleFeatureSettings = {
      targetFunctionArn: `arn:aws:lambda:${region}:${accountId}:function:${functionName}`,
      ...(holdSeconds && { holdSeconds }),
      ...(lingerSeconds && { lingerSeconds })
    };
    return settings;
  },
  workflow: {
    memory: 256,
    timeout: 60,
    runTimeout: 3600,
    // The stack's own functions and nothing else, whatever the settings name as the target. One statement of each kind
    // the foundation offers, so the real-AWS scenario proves each of them against a function of another stack.
    iamRoleStatements: ({ config, stack }) => [
      // The ARN CloudFormation resolves for the function.
      allowOnStackResources({
        actions: ['lambda:TagResource'],
        resources: config.functions.map(({ cfLogicalName }) => stackResource.arnAttribute(cfLogicalName))
      }),
      // The ARN written out with the function's name, which is what a function's `Ref` gives.
      allowOnStackResources({
        actions: ['lambda:UntagResource'],
        resources: config.functions.map(({ cfLogicalName }) =>
          stackResource.arnFromTemplate(
            `arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:function:\${${cfLogicalName}}`
          )
        )
      }),
      // Reading the function's tags: the next run learns from them whether a tag call without a clear answer was applied.
      allowOnStackResources({
        actions: ['lambda:ListTags'],
        resources: config.functions.map(({ cfLogicalName }) => stackResource.arnAttribute(cfLogicalName))
      }),
      // Every function that carries this stack's tag.
      allowOnResourcesTaggedWithStack({
        actions: ['lambda:PutFunctionRecursionConfig'],
        resourceArnPatterns: ['arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:*'],
        stackName: stack.stackName
      })
    ]
  }
};
