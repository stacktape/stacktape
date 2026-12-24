import { describe, expect, test } from 'bun:test';
import type { CloudFormationClient } from '@aws-sdk/client-cloudformation';
import {
  DeleteChangeSetCommand,
  type ListStackResourcesCommand,
  type ListStacksCommand,
  StackStatus
} from '@aws-sdk/client-cloudformation';
import { AwsCloudFormationStacks } from '../../src/aws/cloudformation-stacks';

type Send = CloudFormationClient['send'];

const capabilityWith = (send: Send) =>
  new AwsCloudFormationStacks({
    createClient: () => ({ send }) as CloudFormationClient,
    getErrorHandler: (message) => (error) => {
      throw new Error(message, { cause: error });
    }
  });

describe('CloudFormation stack operations', () => {
  test.each(['Stack with id example does not exist', 'Stack [example] does not exist'])(
    'treats a missing stack as empty: %s',
    async (message) => {
      const cloudFormation = capabilityWith((async () => {
        throw new Error(message);
      }) as Send);
      await expect(cloudFormation.getDetails('example')).resolves.toBeNull();
      await expect(cloudFormation.getResources('example')).resolves.toEqual([]);
    }
  );

  test.each(['AccessDenied', 'Stack [example] does not exist: permission denied'])(
    'preserves other failures: %s',
    async (message) => {
      const cloudFormation = capabilityWith((async () => {
        throw new Error(message);
      }) as Send);
      await expect(cloudFormation.getDetails('example')).rejects.toThrow('Could not fetch existing stack information.');
      await expect(cloudFormation.getResources('example')).rejects.toThrow(
        'Could not fetch existing stack information.'
      );
    }
  );

  test('keeps the exact CloudFormation no-update response as a successful skipped update', async () => {
    const cloudFormation = capabilityWith((async () => {
      throw new Error('No updates are to be performed.');
    }) as Send);

    await expect(cloudFormation.update('https://example.com/template.yml', { StackName: 'example' })).resolves.toEqual({
      skipped: true
    });
  });

  /** Answers the change-set requests with one status; a regression that keeps polling fails instead of hanging. */
  const changeSetWith = (status: { Status: 'FAILED'; StatusReason: string } | { Status: 'CREATE_COMPLETE' }) => {
    let describeCalls = 0;
    const deleted: unknown[] = [];
    const cloudFormation = capabilityWith((async (command: { input: object }) => {
      if (command instanceof DeleteChangeSetCommand) {
        deleted.push(command.input);
        return {};
      }
      if ('TemplateBody' in command.input) return { Id: 'change-set', StackId: 'stack' };
      if (++describeCalls > 3) throw new Error('Still polling a failed change set.');
      return { ...status, Changes: status.Status === 'CREATE_COMPLETE' ? [{ Type: 'Resource' }] : undefined };
    }) as Send);
    return { cloudFormation, deleted };
  };
  const preview = { StackName: 'example', ChangeSetName: 'preview', TemplateBody: '{}' };

  test.each([
    "The submitted information didn't contain changes. Submit different information to create a change set.",
    'No updates are to be performed.'
  ])('treats a change set CloudFormation failed for having no changes as an empty preview: %s', async (reason) => {
    const { cloudFormation, deleted } = changeSetWith({ Status: 'FAILED', StatusReason: reason });
    await expect(cloudFormation.createChangeSet(preview)).resolves.toMatchObject({ changes: [] });
    expect(deleted).toEqual([{ ChangeSetName: 'change-set' }]);
  });

  test('reports why CloudFormation failed a change set instead of waiting for it', async () => {
    const { cloudFormation, deleted } = changeSetWith({
      Status: 'FAILED',
      StatusReason: 'No export named shared-vpc-id found.'
    });
    await expect(cloudFormation.createChangeSet(preview)).rejects.toThrow('No export named shared-vpc-id found.');
    expect(deleted).toEqual([{ ChangeSetName: 'change-set' }]);
  });

  test('deletes the preview change set after reading its changes, and a failed delete does not fail the preview', async () => {
    const { cloudFormation, deleted } = changeSetWith({ Status: 'CREATE_COMPLETE' });
    await expect(cloudFormation.createChangeSet(preview)).resolves.toMatchObject({ changes: [{ Type: 'Resource' }] });
    expect(deleted).toEqual([{ ChangeSetName: 'change-set' }]);

    const failingDelete = capabilityWith((async (command: { input: object }) => {
      if (command instanceof DeleteChangeSetCommand) throw new Error('AccessDenied');
      if ('TemplateBody' in command.input) return { Id: 'change-set', StackId: 'stack' };
      return { Status: 'CREATE_COMPLETE', Changes: [] };
    }) as Send);
    await expect(failingDelete.createChangeSet(preview)).resolves.toMatchObject({ changes: [] });
  });

  test('lists every page of the existing stacks without asking for deleted ones', async () => {
    const requests: ListStacksCommand['input'][] = [];
    const cloudFormation = capabilityWith((async ({ input }: ListStacksCommand) => {
      requests.push(input);
      return input.NextToken
        ? { StackSummaries: [{ StackName: 'second' }] }
        : { StackSummaries: [{ StackName: 'first' }], NextToken: 'page-2' };
    }) as Send);

    await expect(cloudFormation.list()).resolves.toMatchObject([{ StackName: 'first' }, { StackName: 'second' }]);
    expect(requests.map(({ NextToken }) => NextToken)).toEqual([undefined, 'page-2']);
    for (const { StackStatusFilter } of requests) {
      expect(new Set(StackStatusFilter).add('DELETE_COMPLETE')).toEqual(new Set(Object.values(StackStatus)));
      expect(StackStatusFilter).not.toContain('DELETE_COMPLETE');
    }
  });

  test('follows every stack-resource page in service order', async () => {
    const pages = [
      {
        StackResourceSummaries: [
          {
            LastUpdatedTimestamp: new Date('2026-01-01T00:00:00.000Z'),
            LogicalResourceId: 'First',
            ResourceStatus: 'CREATE_COMPLETE',
            ResourceType: 'AWS::S3::Bucket'
          }
        ],
        NextToken: 'page-2'
      },
      {
        StackResourceSummaries: [
          {
            LastUpdatedTimestamp: new Date('2026-01-01T00:00:01.000Z'),
            LogicalResourceId: 'Second',
            ResourceStatus: 'CREATE_COMPLETE',
            ResourceType: 'AWS::SQS::Queue'
          }
        ]
      }
    ];
    const cloudFormation = capabilityWith((async (command: ListStackResourcesCommand) => {
      if (pages.length === 1 && command.input.NextToken !== 'page-2') throw new Error('missing pagination token');
      return pages.shift();
    }) as Send);

    await expect(cloudFormation.getResources('example')).resolves.toEqual([
      {
        LastUpdatedTimestamp: new Date('2026-01-01T00:00:00.000Z'),
        LogicalResourceId: 'First',
        ResourceStatus: 'CREATE_COMPLETE',
        ResourceType: 'AWS::S3::Bucket'
      },
      {
        LastUpdatedTimestamp: new Date('2026-01-01T00:00:01.000Z'),
        LogicalResourceId: 'Second',
        ResourceStatus: 'CREATE_COMPLETE',
        ResourceType: 'AWS::SQS::Queue'
      }
    ]);
  });
});
