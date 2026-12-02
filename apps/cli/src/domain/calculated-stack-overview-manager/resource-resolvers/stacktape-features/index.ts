import { cfnResource } from '@stacktape/cloudformation/resource';
import { getAtt, ref } from '@stacktape/cloudformation/intrinsics';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import type { StpHelperLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import {
  getFeatureRecordStatements,
  getInternalWorkflowBaseStatements,
  getStageCheckBaseStatements
} from '@domain-services/stacktape-features/stack-additions';
import { findUserResourceWithSameLogicalIds } from '@domain-services/stacktape-features/names';
import { assertStackScopedStatements } from '@domain-services/stacktape-features/role-statements';
import { templateManager } from '@domain-services/template-manager';
import { type StageCheckEvent, STAGE_CHECK_INTERVAL_MINUTES } from '@helper-lambdas/stage-runtime/contracts';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { stackMetadataNames } from '@stacktape/naming/stack-metadata-names';
import { transformIntoCloudformationSubstitutedString } from '@utils/cloudformation';
import { CliError } from '@utils/errors';
import { resolveFunction } from '../functions';
import { getEventBusRuleLambdaPermission } from '../functions/events/utils';
import { resolveStageWaker } from './stage-waker';

/** AWS's limit for a Lambda function name. */
const MAX_FUNCTION_NAME_LENGTH = 64;

/**
 * Refuses a config whose resource names would give the same CloudFormation or AWS names as what Stacktape adds for a
 * feature. Checked only here, when a feature is on, so no existing stack starts failing over a name it already uses.
 */
const assertNamesAreFree = (internalFunctions: StpHelperLambdaFunction[]) => {
  const collision = findUserResourceWithSameLogicalIds({
    internalNames: internalFunctions.map(({ name }) => name),
    userResourceNames: configManager.allConfigResources.map(({ name }) => name)
  });
  if (collision) {
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_RESOURCE_NAME_TAKEN_BY_STACKTAPE_FEATURE',
      message: `Resource name \`${collision.userResourceName}\` gives the same CloudFormation names as \`${collision.internalName}\`, a function Stacktape adds to the stack for a feature this config turns on.`,
      hints: `Rename \`${collision.userResourceName}\`.`
    });
  }
  const internalFunctionNames = new Set(internalFunctions.map(({ resourceName }) => resourceName));
  const taken = configManager.allLambdasToUpload.find(
    (lambda) =>
      !internalFunctions.some(({ name }) => name === lambda.name) && internalFunctionNames.has(lambda.resourceName)
  );
  const tooLong = internalFunctions.find(({ resourceName }) => resourceName.length > MAX_FUNCTION_NAME_LENGTH);
  if (taken || tooLong || internalFunctionNames.size !== internalFunctions.length) {
    // The names are built to rule this out; reaching it means the naming changed.
    throw new Error(
      `A function Stacktape adds for a feature has an unusable name (${taken?.resourceName ?? tooLong?.resourceName ?? 'duplicate'}).`
    );
  }
};

/**
 * Adds what the stack needs for the features that act inside it: each feature's durable workflow, and the stage check
 * with its schedule. A stack that uses no such feature gets nothing from here, so its template does not change.
 */
export const resolveStacktapeFeatures = () => {
  const features = configManager.stacktapeFeatures;
  const settings = configManager.stageSettings;
  const stageCheck = configManager.stageCheckFunction;
  if (!features.length || !settings || !stageCheck) return;

  const workflows = configManager.internalWorkflowFunctions;
  const stageWaker = configManager.stageWakerFunction;
  assertNamesAreFree([...workflows, stageCheck, ...(stageWaker ? [stageWaker] : [])]);
  const context = { config: configManager, stack: calculatedStackOverviewManager.context };

  // Before the role checks below: a feature's own resources, which its statements may name.
  for (const { definition } of features) {
    if (definition.templateOverride) {
      templateManager.addFinalTemplateOverrideFn(async (template) => definition.templateOverride!(context, template));
    }
  }

  for (const workflow of workflows) {
    const { definition } = features.find(({ definition: { feature } }) => feature === workflow.stacktapeFeature)!;
    const featureStatements = definition.workflow!.iamRoleStatements(context);
    resolveFunction({
      lambdaProps: {
        ...workflow,
        iamRoleStatements: [
          ...getInternalWorkflowBaseStatements(context),
          ...getFeatureRecordStatements(context, definition.recordKeys ?? [], { write: true }),
          ...featureStatements
        ]
      }
    });
    // Against the finished template: a statement may name a resource that a later resolver adds.
    templateManager.addFinalTemplateOverrideFn(async (template) => {
      assertStackScopedStatements({
        owner: `the ${definition.feature} workflow`,
        statements: featureStatements,
        template
      });
    });
  }

  const checkStatements = features.flatMap(({ definition }) => definition.checkIamRoleStatements?.(context) ?? []);
  assertStackScopedStatements({
    owner: 'the stage check',
    statements: checkStatements,
    template: templateManager.template,
    readOnly: true
  });
  resolveFunction({
    lambdaProps: {
      ...stageCheck,
      iamRoleStatements: [
        ...getStageCheckBaseStatements(context, workflows),
        ...getFeatureRecordStatements(
          context,
          features.flatMap(({ definition }) => definition.recordKeys ?? []),
          { write: false }
        ),
        ...checkStatements
      ]
    }
  });

  const { nameChain, cfLogicalName, name } = stageCheck;
  // Only which release the tick belongs to. Settings never travel in the rule: its input is limited to 8,192
  // characters, and a late delivery would bring old settings with it.
  const input: StageCheckEvent = {
    stacktapeStageCheck: {
      stackId: ref('AWS::StackId') as unknown as string,
      settingsRevision: settings.revision,
      time: '<time>'
    }
  };
  calculatedStackOverviewManager.addCfChildResource({
    nameChain,
    cfLogicalName: cfLogicalNames.stageCheckScheduleRule(),
    resource: cfnResource('AWS::Events::Rule', {
      State: 'ENABLED',
      ScheduleExpression: `rate(${STAGE_CHECK_INTERVAL_MINUTES} minutes)`,
      Targets: [
        {
          Id: 'stage-check',
          Arn: getAtt(cfLogicalName, 'Arn'),
          // The next tick does the work of one that could not be delivered.
          RetryPolicy: { MaximumRetryAttempts: 1, MaximumEventAgeInSeconds: 120 },
          InputTransformer: {
            // A fixed input would replace the event, and with it the scheduled time the check needs.
            InputPathsMap: { time: '$.time' },
            InputTemplate: transformIntoCloudformationSubstitutedString(input)
          }
        }
      ]
    })
  });
  calculatedStackOverviewManager.addCfChildResource({
    nameChain,
    cfLogicalName: cfLogicalNames.stageCheckScheduleRulePermission(),
    resource: getEventBusRuleLambdaPermission({
      lambdaEndpointArn: getAtt(cfLogicalName, 'Arn'),
      eventBusRuleArn: getAtt(cfLogicalNames.stageCheckScheduleRule(), 'Arn')
    })
  });
  // A tick that failed is not run again later: Lambda would retry it for up to six hours, long after the next tick.
  calculatedStackOverviewManager.addCfChildResource({
    nameChain,
    cfLogicalName: cfLogicalNames.lambdaInvokeConfig(name),
    resource: cfnResource('AWS::Lambda::EventInvokeConfig', {
      FunctionName: ref(cfLogicalName),
      Qualifier: '$LATEST',
      MaximumRetryAttempts: 0,
      MaximumEventAgeInSeconds: 120
    })
  });
  // `sleep.whenIdle`: the function a sleeping stage's routes lead to, and what a sleep swaps them to.
  resolveStageWaker({ context, workflows });

  // The CLI reads this before a deploy, rollback or delete to find the settings the deployed functions use.
  calculatedStackOverviewManager.addStackMetadata({
    metaName: stackMetadataNames.stageSettingsRevision(),
    metaValue: settings.revision,
    showDuringPrint: false
  });
};
