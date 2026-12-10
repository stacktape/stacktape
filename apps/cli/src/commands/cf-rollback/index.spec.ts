import { describe, expect, test } from 'bun:test';
import { executeCloudFormationRollbackOperation } from './index';

const setUp = ({ reconcile = async () => {} }: { reconcile?: () => Promise<void> } = {}) => {
  const order: string[] = [];
  const spinner = { error: () => {}, success: () => {} };
  return {
    order,
    operation: {
      deploymentArtifacts: {
        deleteArtifactsRollbackedDeploy: async () => {
          order.push('artifacts deleted');
        }
      },
      stack: {
        rollbackStack: async () => {
          order.push('rolled back');
        }
      },
      stackName: 'shop-staging',
      stage: {
        reconcile: async () => {
          order.push('reconciled');
          await reconcile();
        },
        settle: async () => {
          order.push('release named');
        }
      },
      tui: { createSpinner: () => spinner, prettyStackName: (name: string) => name }
    }
  };
};

describe('cf:rollback of a stack with a feature that acts inside it', () => {
  test('brings back what the feature changed before CloudFormation rolls back, and names the release after', async () => {
    const { order, operation } = setUp();
    await executeCloudFormationRollbackOperation(operation);
    expect(order).toEqual(['reconciled', 'rolled back', 'release named', 'artifacts deleted']);
  });

  test('does not roll back when the stage could not be brought back', async () => {
    const { order, operation } = setUp({
      reconcile: async () => {
        throw new Error('The database did not start.');
      }
    });
    await expect(executeCloudFormationRollbackOperation(operation)).rejects.toThrow('The database did not start.');
    expect(order).toEqual(['reconciled']);
  });

  test('a stack without such a feature rolls back as before', async () => {
    const { order, operation } = setUp();
    const { stage: _none, ...plain } = operation;
    await executeCloudFormationRollbackOperation(plain);
    expect(order).toEqual(['rolled back', 'artifacts deleted']);
  });
});
