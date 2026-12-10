import { tuiManager } from '@application-services/tui-manager';
import { configManager } from '@domain-services/config-manager';
import { packagingManager } from '@domain-services/packaging-manager';
import { buildAndUpdateFunctionCode } from '../_utils/fn-deployment';
import { reportDevStartup } from './startup-progress';

/**
 * Durable workflows are not session workloads, and the dev stack's config fingerprint leaves out their code. A start
 * that does not update the dev stack builds each workflow and, when its code differs from what the workflow runs,
 * publishes it through the `stp-live` alias like a fast deploy. New runs use the new code; runs in progress keep the
 * version they started on. A workflow that fails to build keeps its deployed code, and the session goes on.
 */
export const publishChangedDurableWorkflowCode = async ({
  buildAndUpdate = buildAndUpdateFunctionCode
}: { buildAndUpdate?: typeof buildAndUpdateFunctionCode } = {}) => {
  const published: string[] = [];
  for (const { name } of configManager.durableWorkflows) {
    const key = `durable-workflow:${name}`;
    reportDevStartup({
      step: 'DEV_STACK',
      key,
      status: 'started',
      message: `Checking the code of durable workflow ${name}`
    });
    try {
      const { codeUnchanged } = await buildAndUpdate(name, { devMode: true, skipUnchangedCode: true });
      if (!codeUnchanged) published.push(name);
      reportDevStartup({
        step: 'DEV_STACK',
        key,
        status: 'completed',
        message: codeUnchanged
          ? `Durable workflow ${name} already runs this code`
          : `Published the new code of durable workflow ${name}. New runs use it; runs in progress keep their code.`
      });
    } catch (error) {
      const message = `Durable workflow ${name} keeps its deployed code, because the new code could not be published: ${(error as Error).message}`;
      reportDevStartup({ step: 'DEV_STACK', key, status: 'completed', level: 'error', message });
      tuiManager.warn(message);
    } finally {
      packagingManager.clearPackagedJobs();
    }
  }
  return published;
};
