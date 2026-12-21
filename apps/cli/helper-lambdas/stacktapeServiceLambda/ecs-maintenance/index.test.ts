import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { AutoScalingClient } from '@aws-sdk/client-auto-scaling';
import { CodeDeployClient } from '@aws-sdk/client-codedeploy';
import { ECSClient } from '@aws-sdk/client-ecs';
import runMaintenance from './index';

type Command = { constructor: { name: string }; input: Record<string, any> };

const event = {
  ecsServiceArn: 'arn:aws:ecs:eu-west-1:111111111111:service/app-cluster/app-service',
  asgName: 'app-asg',
  codeDeployApplicationName: 'app-codedeploy',
  codeDeployDeploymentGroupName: 'app-group'
};

/**
 * The scheduled job moves an EC2-backed ECS service onto fresh instances. Every AWS call is recorded when it finishes;
 * the placement constraint update answers last of all calls, so a job that does not wait for it records it late.
 */
describe('ECS scheduled maintenance', () => {
  const finished: string[] = [];
  let updateError: Error | undefined;
  const stubs: { mockRestore: () => void }[] = [];

  const record = async (command: Command, delayMs = 0) => {
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    finished.push(command.constructor.name.replace('Command', ''));
  };

  beforeEach(() => {
    finished.length = 0;
    updateError = undefined;
    stubs.push(
      spyOn(ECSClient.prototype, 'send').mockImplementation((async (command: Command) => {
        if (command.constructor.name === 'UpdateServiceCommand' && command.input.placementConstraints) {
          await new Promise((resolve) => setTimeout(resolve, 30));
          if (updateError) throw updateError;
          finished.push('UpdateServicePlacement');
          return {};
        }
        await record(command);
        return {
          services: [
            {
              taskDefinition: 'arn:task:1',
              loadBalancers: [{ containerName: 'app', containerPort: 3000 }],
              networkConfiguration: {},
              capacityProviderStrategy: []
            }
          ]
        };
      }) as any),
      spyOn(CodeDeployClient.prototype, 'send').mockImplementation((async (command: Command) => {
        await record(command);
        return { deployments: [] };
      }) as any),
      spyOn(AutoScalingClient.prototype, 'send').mockImplementation((async (command: Command) => {
        await record(command);
        return { AutoScalingGroups: [{ AutoScalingGroupName: 'app-asg', DesiredCapacity: 2, MaxSize: 3 }] };
      }) as any)
    );
  });

  afterEach(() => stubs.splice(0).forEach((stub) => stub.mockRestore()));

  test('a blue/green redeploy starts only after the placement constraint is applied', async () => {
    await runMaintenance(event as any);

    expect(finished).toEqual([
      'UpdateServicePlacement',
      'DescribeServices',
      'ListDeployments',
      'CreateDeployment',
      'DescribeAutoScalingGroups',
      'SetDesiredCapacity'
    ]);
  });

  test('a failed placement constraint update fails the job before any redeploy or scaling', async () => {
    updateError = Object.assign(new Error('AccessDeniedException'), { name: 'AccessDeniedException' });

    await expect(runMaintenance(event as any)).rejects.toThrow('AccessDeniedException');
    expect(finished).toEqual([]);
  });
});
