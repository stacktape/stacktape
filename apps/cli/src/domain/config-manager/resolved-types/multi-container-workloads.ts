import type { Convex } from '@stacktape/config/convex';
import type {
  ContainerWorkload,
  ContainerWorkloadContainer,
  ContainerWorkloadScaling
} from '@stacktape/config/multi-container-workloads';
import type { PrivateService } from '@stacktape/config/private-services';
import type { ReleaseCommand } from '@stacktape/config/shared';
import type { WebService } from '@stacktape/config/web-services';
import type { WorkerService } from '@stacktape/config/worker-services';
import type { ResolvedEnvironmentVar, ResolvedIamRoleStatement } from './shared';

/** A container of a workload after resolution: Stacktape may set environment values that CloudFormation resolves. */
export type StpContainerWorkloadContainer = Omit<ContainerWorkloadContainer, 'environment'> & {
  environment?: ResolvedEnvironmentVar[];
};

export type StpContainerWorkload = Omit<ContainerWorkload['properties'], 'containers' | 'iamRoleStatements'> & {
  containers: StpContainerWorkloadContainer[];
  iamRoleStatements?: ResolvedIamRoleStatement[];
  /**
   * The instance range, which every producer of a container workload supplies.
   *
   * `ConfigManager` merges it from `RESOURCE_DEFAULTS` for an authored `multi-container-workload`; the web, private
   * and worker service families pass their own already-defaulted `scaling` down to the workload they synthesize; and
   * Convex hard-codes 1/1 for its backend and dashboard workloads.
   *
   * `scalingPolicy` deliberately stays optional. The defaults table does fill it, but the Convex producer does not,
   * so requiring it here would describe fewer workloads than actually reach this type.
   */
  scaling: ContainerWorkloadScaling & { minInstances: number; maxInstances: number };
  /** Internal propagation of the web-service opt-in. */
  codeSwap?: boolean;
  releaseCommand?: string | ReleaseCommand;
  /**
   * The workload exists only to run the release command of this function or site: a task definition and what it needs,
   * with no service. Their packages can't run a migration tool, so the command runs in an image of the whole project.
   */
  releaseTaskOf?: string;
  name: string;
  type: ContainerWorkload['type'];
  configParentResourceType:
    | WebService['type']
    | PrivateService['type']
    | WorkerService['type']
    | ContainerWorkload['type']
    | Convex['type'];
  nameChain: string[];
};
export interface ECSBlueGreenService {
  Type: 'Stacktape::ECSBlueGreenV1::Service';
  Properties: {
    ECSService: import('@stacktape/cloudformation/resources/aws-ecs-service').ServiceProperties;
    StackName: import('@stacktape/cloudformation/intrinsics').CloudFormationValue<string>;
    CodeDeployApplicationName: import('@stacktape/cloudformation/intrinsics').CloudFormationValue<string>;
    CodeDeployDeploymentGroupName: import('@stacktape/cloudformation/intrinsics').CloudFormationValue<string>;
    LifecycleEventHooks?: {
      AfterAllowTraffic?: import('@stacktape/cloudformation/intrinsics').CloudFormationValue<string>;
      BeforeAllowTraffic?: import('@stacktape/cloudformation/intrinsics').CloudFormationValue<string>;
    };
  };
  DependsOn: string[];
}
