import type { StackInfoMapResource } from '@domain-services/stack-info/types';
import type { StpResourceType } from '@domain-services/config-manager/resolved-types/resources';
import { applicationManager } from '@application-services/application-manager';
import { tuiManager } from '@application-services/tui-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { isDeployedRedisResourceType } from '@domain-services/deployed-stack-overview-manager/redis-resource-type';
import { stpErrors } from '@errors';
import { CliError } from '@utils/errors';
import { startPortForwardingSessions } from '@utils/ssm-session';
import { initializeStackServicesForWorkingWithDeployedStack, requiredArg } from '../_utils/initialization';
import { assertStageAwakeFor, bastionOfCommand } from '../_utils/sleeping-stage';

export const commandBastionTunnel = async () => {
  const { args } = await initializeStackServicesForWorkingWithDeployedStack({
    commandModifiesStack: false,
    commandRequiresConfig: false
  });

  const { bastionResource } = args;
  const resourceName = requiredArg(args, 'resourceName');

  const deployedStpResource = deployedStackOverviewManager.getStpResource({ nameChain: resourceName });
  if (!deployedStpResource) {
    throw stpErrors.e98({ stpResourceName: resourceName });
  }
  if (!isBastionTunnelingPossible({ resource: deployedStpResource })) {
    throw stpErrors.e99({
      stpResourceName: resourceName,
      stpResourceType: deployedStpResource.resourceType as StpResourceType
    });
  }

  await assertStageAwakeFor({ needs: [resourceName, bastionOfCommand(bastionResource)] });

  const targets = deployedStackOverviewManager.resolveBastionTunnelsForTarget({
    targetStpName: resourceName,
    bastionStpName: bastionResource
  });

  const tunnels = await startPortForwardingSessions({
    targets,
    startAtPort: args.localTunnelingPort
  });

  tuiManager.info(
    `Tunnels open (local -> remote):\n\n${targets
      .map(({ label }, index) => {
        return ` - ${tuiManager.prettyResourceName(resourceName)} ${tuiManager.colorize(
          'gray',
          label
        )} --> ${tuiManager.colorize('green', `127.0.0.1:${tunnels[index].localPort}`)}`;
      })
      .join('\n')}\n`
  );

  applicationManager.registerCleanUpHook(async () => {
    return Promise.all(tunnels.map((tunnel) => tunnel.kill()));
  });

  const closedTunnel = await Promise.race(
    tunnels.map(async (tunnel) => {
      await tunnel.waitForExit();
      return tunnel;
    })
  ).finally(async () => {
    // A signal's cleanup hook closes the plugin before AWS session termination finishes.
    // Keep the command alive until that shared cleanup completes; otherwise the CLI wrapper
    // can exit from the interrupted command while the server session is still active.
    await Promise.all(tunnels.map((tunnel) => tunnel.kill()));
  });
  throw new CliError({
    category: 'AWS',
    code: 'SSM_TUNNEL_CLOSED',
    message: `The SSM tunnel on 127.0.0.1:${closedTunnel.localPort} closed.`,
    hints: 'The session may have expired or lost its connection. Run the command again to reconnect.'
  });
};

const isBastionTunnelingPossible = ({ resource }: { resource: StackInfoMapResource }) => {
  const supportedResourceTypes: StpResourceType[] = [
    'relational-database',
    'redis',
    'application-load-balancer',
    'private-service'
  ];
  if (
    !supportedResourceTypes.includes(resource.resourceType as StpResourceType) &&
    !isDeployedRedisResourceType(resource.resourceType)
  ) {
    return false;
  }
  if (resource.resourceType === 'private-service' && !resource._nestedResources?.loadBalancer) {
    return false;
  }
  return true;
};
