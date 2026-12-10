import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { TELEMETRY_NOTICE, TELEMETRY_NOTICE_VERSION } from '@utils/telemetry-allowlist';
import { accountFreeTelemetryWouldSend, markTelemetryNoticeShown } from '@utils/telemetry';

/**
 * Without an account, nothing is sent before this machine has shown the current telemetry notice once. Machine-readable
 * output cannot show it, so such a run sends nothing and a later run with readable output shows it.
 */
export const showTelemetryNoticeOnce = async () => {
  if (!globalStateManager.isAccountFree || globalStateManager.telemetryReporter || !accountFreeTelemetryWouldSend())
    return;
  if ((globalStateManager.persistedState?.telemetryNoticeVersion ?? 0) >= TELEMETRY_NOTICE_VERSION) {
    markTelemetryNoticeShown();
    return;
  }
  if (tuiManager.mode === 'jsonl') return;
  tuiManager.info(TELEMETRY_NOTICE);
  try {
    await globalStateManager.saveTelemetryNoticeVersion(TELEMETRY_NOTICE_VERSION);
  } catch {
    // An unwritable home only means the notice is shown again next time.
  }
  markTelemetryNoticeShown();
};
