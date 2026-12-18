import { testRender } from '@opentui/solid';
import { operationProgress, type Activity } from '@application-services/operation-manager';
import { interactionCoordinator } from '@application-services/tui-manager/interaction/coordinator';
import { tuiState } from '@application-services/tui-manager/progress/state';
import { ProgressDashboard } from '@application-services/tui-manager/progress/views/dashboard';

type Scene = { name: string; prepare: () => unknown; width?: number; height?: number };

const reset = () => {
  interactionCoordinator.rejectAllPending();
  tuiState.reset();
  tuiState.setHeader({
    action: 'DEPLOYING',
    projectName: 'checkout-api',
    stageName: 'production',
    region: 'eu-west-1'
  });
};

type SceneActivities = { packaging: Activity; paymentsBuild: Activity };

const buildStep = (packaging: Activity, workload: string) =>
  packaging
    .declare({
      kind: 'PACKAGE_WORKLOAD',
      title: `Packaging ${workload}`,
      instance: workload,
      subject: { resource: workload },
      group: true
    })
    .child({ kind: 'BUILD_CODE', title: `Building ${workload}` });

const baseActivities = (): SceneActivities => {
  tuiState.setCurrentPhase('BUILD_AND_PACKAGE');
  const packaging = operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging workloads' });
  buildStep(packaging, 'checkout-api').succeed({ message: 'Built checkout-api' });
  const paymentsBuild = buildStep(packaging, 'payments-worker');
  paymentsBuild.update({ note: 'Installing dependencies' });
  return { packaging, paymentsBuild };
};

/** 14 resources: 3 created, 9 updated, 2 deleted. */
const STACK_RESOURCES = [
  ...['CheckoutApiLogGroup', 'OrdersQueue', 'OrdersQueuePolicy'].map((logicalId) => ({
    logicalId,
    action: 'CREATE' as const
  })),
  ...[
    'CheckoutApiTaskDefinition',
    'PaymentsWorkerFunction',
    'checkout-api',
    'orders-db',
    'CheckoutApiTargetGroup',
    'HttpApiStage',
    'PaymentsWorkerRole',
    'AssetsBucketPolicy',
    'CdnDistribution'
  ].map((logicalId) => ({ logicalId, action: 'UPDATE' as const })),
  ...['LegacyQueue', 'LegacyQueuePolicy'].map((logicalId) => ({ logicalId, action: 'DELETE' as const }))
];

const scenes: Scene[] = [
  { name: 'build-and-package', prepare: baseActivities },
  {
    name: 'cloudformation-deploy',
    prepare: () => {
      baseActivities().packaging.succeed({ message: 'Packaged 2 workloads' });
      tuiState.setCurrentPhase('DEPLOY');
      const stack = operationProgress.start({ kind: 'UPDATE_STACK', title: 'Updating CloudFormation stack' });
      operationProgress.stackOperation(stack, 'update', STACK_RESOURCES);
      const types: Record<string, string> = { 'checkout-api': 'AWS::ECS::Service', 'orders-db': 'AWS::RDS::DBCluster' };
      for (const { logicalId, action } of STACK_RESOURCES.slice(0, 5)) {
        operationProgress.stackResource(stack, { logicalId, action, status: 'complete' });
      }
      for (const logicalId of ['checkout-api', 'orders-db']) {
        operationProgress.stackResource(stack, {
          logicalId,
          resourceType: types[logicalId],
          action: 'UPDATE',
          status: 'in-progress'
        });
      }
      stack.update({ note: '5 of 14 resources complete', progress: { done: 5, total: 14, unit: 'resources' } });
    }
  },
  { name: 'narrow-terminal', width: 60, height: 24, prepare: baseActivities },
  {
    name: 'completion',
    prepare: () => {
      const { packaging, paymentsBuild } = baseActivities();
      paymentsBuild.succeed({ message: 'Built payments-worker' });
      packaging.succeed({ message: 'Packaged 2 workloads' });
      tuiState.setSummary({
        success: true,
        message: 'DEPLOYMENT SUCCESSFUL',
        links: [{ label: 'Console', url: 'https://console.stacktape.com/example' }]
      });
    }
  }
];

const renderScene = async (scene: Scene): Promise<string> => {
  reset();
  scene.prepare();
  tuiState.flushPendingNotifications();
  const app = await testRender(
    () => <ProgressDashboard onQuit={() => {}} onCancel={() => {}} onSwitchView={() => {}} />,
    { width: scene.width ?? 100, height: scene.height ?? 32 }
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  await app.renderOnce();
  const frame = app.captureCharFrame();
  app.renderer.destroy();
  return `\n${'='.repeat(24)} ${scene.name} ${'='.repeat(24)}\n${frame}`;
};

export const renderAllScenes = async (): Promise<string> => {
  const frames: string[] = [];
  for (const scene of scenes) frames.push(await renderScene(scene));
  interactionCoordinator.rejectAllPending();
  tuiState.reset();
  return `${frames.join('\n')}\n`;
};
