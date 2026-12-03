import { EXAMPLE_TAG_NAME, type ExampleFeatureSettings } from '@helper-lambdas/exampleInternalWorkflow/contract';
import { withOperationFinished } from '@helper-lambdas/stage-runtime/stage-state';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import type { StageReconciler } from './reconcile';

/**
 * The example feature's reconciler. It shows the two things a real one does:
 *
 * - Before any operation: finish or cancel what a run left half-done. The example has nothing to finish, so it clears
 *   the operation a run recorded and did not complete.
 * - When the feature goes away while the stack stays: undo what the feature changed. The example removes its tag.
 */
export const exampleReconciler: StageReconciler = {
  feature: 'example',
  title: 'the example feature',
  // A real feature says what a failure can leave, and whether the operation can go on with it.
  onFailure: { action: 'stop', leftBehind: 'The example tag may stay on its function.' },
  reconcile: async ({ operation, removingFeature, settings, state, updateState, info }) => {
    if (state?.operation) {
      info(`Example feature: cancelled the "${state.operation.kind}" operation that a run had started.`);
      await updateState((current) => current && withOperationFinished(current, { phase: 'idle' }));
    }
    const target = (settings?.features.example as ExampleFeatureSettings | undefined)?.targetFunctionArn;
    // A delete removes the function with its tags.
    if (removingFeature && operation !== 'delete' && target && state?.data?.touches) {
      info('Example feature: removing its tag from the function, because the feature is turned off.');
      await awsSdkManager.lambda.untagFunction({ lambdaArn: target, tagKeys: [EXAMPLE_TAG_NAME] });
    }
  }
};
