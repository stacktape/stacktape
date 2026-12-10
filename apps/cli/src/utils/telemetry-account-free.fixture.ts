import { globalStateManager } from '@application-services/global-state-manager';
import { markTelemetryNoticeShown } from './telemetry';
import { recordConfigResources } from './telemetry-context';

// Preloaded by `telemetry.spec.ts` for the rules without an account: a CLI that has shown the notice and loaded a
// config. Its invocation ID and resource names stand for values that must not leave the machine.
globalStateManager.systemId = 'synthetic-install-id';
globalStateManager.invocationId = 'synthetic-private-invocation';
recordConfigResources({
  syntheticPrivateApi: { type: 'web-service' },
  syntheticPrivateWorker: { type: 'web-service' },
  syntheticPrivateTable: { type: 'dynamo-db-table' }
});
markTelemetryNoticeShown();
