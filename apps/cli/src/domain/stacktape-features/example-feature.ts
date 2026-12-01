import type { ExampleFeatureSettings } from '@helper-lambdas/exampleInternalWorkflow/contract';
import { CliError } from '@utils/errors';
import type { StacktapeFeatureDefinition } from './definitions';
import { allowOnStackResources, stackResource } from './role-statements';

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
  settings: ({ config, stack }) => {
    if (process.env[EXAMPLE_FEATURE_ENV] !== '1' || config.deploymentContext.command === 'dev') return undefined;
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
    // The stack's own functions and nothing else, whatever the settings name as the target.
    iamRoleStatements: ({ config }) => [
      allowOnStackResources({
        actions: ['lambda:TagResource'],
        resources: config.functions.map(({ cfLogicalName }) => stackResource.arnAttribute(cfLogicalName))
      })
    ]
  }
};
