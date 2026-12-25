import type { ContainerDefinition } from '@aws-sdk/client-ecs';

/** ECS task health includes checks on essential containers, including generated supervisor checks. */
export const hasEssentialContainerHealthCheck = (containers: ContainerDefinition[] = []): boolean =>
  containers.some(({ healthCheck, essential }) => healthCheck && essential !== false);
