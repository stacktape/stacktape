import type { EcsServiceScheduledMaintenanceRuleInput } from '@domain-services/config-manager/resolved-types/resources';
import type { Resolved } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import {
  AutoScalingClient,
  DescribeAutoScalingGroupsCommand,
  SetDesiredCapacityCommand
} from '@aws-sdk/client-auto-scaling';
import {
  CodeDeployClient,
  CreateDeploymentCommand,
  DeploymentStatus,
  ListDeploymentsCommand
} from '@aws-sdk/client-codedeploy';
import { DescribeServicesCommand, ECSClient, PlacementConstraintType, UpdateServiceCommand } from '@aws-sdk/client-ecs';

import dayjs from 'dayjs';
import { requireValue } from '../utils';

const ecsClient = new ECSClient({});
const codeDeployClient = new CodeDeployClient({});
const autoscalingClient = new AutoScalingClient({});

// The rule's input is the template's, with each intrinsic function resolved by CloudFormation.
export default async (event: Resolved<EcsServiceScheduledMaintenanceRuleInput>) => {
  // we always need to update placement constraints to ensure only new instances will be used
  const ecsServiceArn = event.ecsServiceArn;
  const [, clusterName, ecsServiceName] = ecsServiceArn.split('/');
  console.info(`[${ecsServiceName}] Updating ECS Service configuration...`);

  // Awaited: the redeploy below must place tasks under the new constraint, and a failed update must stop the job.
  // A blue/green (CodeDeploy) service accepts placement constraint updates too.
  await ecsClient.send(
    new UpdateServiceCommand({
      service: ecsServiceArn,
      cluster: clusterName,
      placementConstraints: [
        {
          type: PlacementConstraintType.MEMBER_OF,
          expression: `registeredAt >= ${dayjs().format('YYYY-MM-DD')}`
        }
      ]
    })
  );
  console.info(`[${ecsServiceName}] Getting ECS Service info...`);
  const { services } = await ecsClient.send(
    new DescribeServicesCommand({ services: [ecsServiceArn], cluster: clusterName })
  );
  const [serviceInfo] = requireValue(services, `the description of ECS service ${ecsServiceName}`);

  if (event.codeDeployApplicationName) {
    console.info(`[${ecsServiceName}] Getting blue-green deployment info...`);
    const { deployments } = await codeDeployClient.send(
      new ListDeploymentsCommand({
        applicationName: event.codeDeployApplicationName,
        deploymentGroupName: event.codeDeployDeploymentGroupName,
        includeOnlyStatuses: [
          DeploymentStatus.BAKING,
          DeploymentStatus.CREATED,
          DeploymentStatus.IN_PROGRESS,
          DeploymentStatus.QUEUED,
          DeploymentStatus.READY
        ]
      })
    );
    if (deployments?.length) {
      console.info(
        `[${ecsServiceName}] There is ongoing blue/green deployment(ID ${deployments[0]}). Skipping re-deploy.`
      );
      return;
    }
    console.info(`[${ecsServiceName}] Starting blue/green ECS Service deployment...`);
    const [loadBalancer] = requireValue(
      serviceInfo.loadBalancers,
      `the load balancers of blue/green ECS service ${ecsServiceName}`
    );
    await codeDeployClient.send(
      new CreateDeploymentCommand({
        applicationName: event.codeDeployApplicationName,
        deploymentGroupName: event.codeDeployDeploymentGroupName,
        deploymentConfigName: 'CodeDeployDefault.ECSAllAtOnce',
        autoRollbackConfiguration: {
          enabled: true,
          events: ['DEPLOYMENT_FAILURE', 'DEPLOYMENT_STOP_ON_ALARM', 'DEPLOYMENT_STOP_ON_REQUEST']
        },
        revision: {
          revisionType: 'AppSpecContent',
          appSpecContent: {
            content: JSON.stringify({
              Resources: [
                {
                  TargetService: {
                    Type: 'AWS::ECS::Service',
                    Properties: {
                      TaskDefinition: serviceInfo.taskDefinition,
                      LoadBalancerInfo: {
                        ContainerName: loadBalancer.containerName,
                        ContainerPort: loadBalancer.containerPort
                      },
                      PlatformVersion: serviceInfo.platformVersion, // should be null in this case anyways
                      NetworkConfiguration: serviceInfo.networkConfiguration,
                      CapacityProviderStrategy: serviceInfo.capacityProviderStrategy
                    }
                  }
                }
              ]
            })
          }
        }
      })
    );
  } else {
    console.info(`[${ecsServiceName}] Starting rolling ECS Service deployment...`);
    await ecsClient.send(
      new UpdateServiceCommand({ service: ecsServiceArn, cluster: clusterName, forceNewDeployment: true })
    );
  }

  // after starting deployment we will manually update the capacity of ASG (double the momentary desired capacity) to initiate and speed up deployment.
  // after deployment is done, ECS Managed Scaling should scale down the capacity again automatically to meet the 100% utilization.
  const { AutoScalingGroups } = await autoscalingClient.send(
    new DescribeAutoScalingGroupsCommand({ AutoScalingGroupNames: [event.asgName] })
  );
  const [asgInfo] = requireValue(AutoScalingGroups, `the description of Auto Scaling group ${event.asgName}`);
  await autoscalingClient.send(
    new SetDesiredCapacityCommand({
      AutoScalingGroupName: asgInfo.AutoScalingGroupName,
      DesiredCapacity: Math.min(
        requireValue(asgInfo.DesiredCapacity, `the desired capacity of Auto Scaling group ${event.asgName}`) * 2,
        requireValue(asgInfo.MaxSize, `the maximum size of Auto Scaling group ${event.asgName}`)
      )
    })
  );
};
