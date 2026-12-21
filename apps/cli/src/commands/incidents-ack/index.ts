import { tuiManager } from '@application-services/tui-manager';
import { initializeControlPlaneOperation, requiredArg } from '../_utils/initialization';

export const commandIncidentsAck = async () => {
  const { apiClient, args } = await initializeControlPlaneOperation();
  const { success } = await apiClient.acknowledgeIncident({ incidentId: requiredArg(args, 'incidentId') });
  tuiManager.info(
    success
      ? `Incident ${args.incidentId} acknowledged.`
      : `Incident ${args.incidentId} was not OPEN — nothing changed.`
  );
  return { success };
};
