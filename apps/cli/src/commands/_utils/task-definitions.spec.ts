import { describe, expect, test } from 'bun:test';
import {
  type TaskDefinitionApi,
  deregisterTaskDefinitionsOfStack,
  describeSlowDeregistration,
  describeTaskDefinitionsLeft,
  familyOfTaskDefinitionArn,
  taskDefinitionsOfStack
} from './task-definitions';

const arn = (family: string, revision: number) =>
  `arn:aws:ecs:eu-west-1:123456789012:task-definition/${family}:${revision}`;

const taskDefinition = (family: string) => ({ Type: 'AWS::ECS::TaskDefinition', Properties: { Family: family } });

/** An account's task definitions as ECS lists them: ACTIVE revisions by family prefix, each with its tags. */
const fakeEcs = (
  revisions: { arn: string; stackName?: string }[],
  { refuse = [] as string[], refuseListing = [] as string[] } = {}
) => {
  const active = new Map(revisions.map((revision) => [revision.arn, revision]));
  const deregistered: string[] = [];
  const ecs: TaskDefinitionApi = {
    listActiveTaskDefinitions: async ({ familyPrefix }) => {
      if (refuseListing.includes(familyPrefix)) throw new Error('not authorized to perform ecs:ListTaskDefinitions');
      return [...active.keys()].filter((taskDefinitionArn) =>
        familyOfTaskDefinitionArn(taskDefinitionArn)!.startsWith(familyPrefix)
      );
    },
    getTaskDefinitionTags: async ({ taskDefinitionArn }) => {
      const { stackName } = active.get(taskDefinitionArn)!;
      return [
        { key: 'stp:project-name', value: 'app' },
        ...(stackName ? [{ key: 'stp:stack-name', value: stackName }] : [])
      ];
    },
    deregisterTaskDefinition: async ({ taskDefinitionArn }) => {
      if (refuse.includes(taskDefinitionArn)) {
        throw Object.assign(new Error('not authorized to perform ecs:DeregisterTaskDefinition'), {
          name: 'AccessDeniedException'
        });
      }
      active.delete(taskDefinitionArn);
      deregistered.push(taskDefinitionArn);
    }
  };
  return { ecs, active, deregistered };
};

describe('the task definition families of a stack', () => {
  test('come from the template and from the revisions CloudFormation registered', () => {
    expect(
      taskDefinitionsOfStack({
        template: {
          Resources: {
            WebTaskDefinition: taskDefinition('app-dev-web-task-definition'),
            WebReleaseTaskDefinition: taskDefinition('app-dev-web-release'),
            Bucket: { Type: 'AWS::S3::Bucket', Properties: {} }
          }
        } as never,
        resources: [
          { ResourceType: 'AWS::ECS::TaskDefinition', PhysicalResourceId: arn('app-dev-web-task-definition', 3) },
          // Half deleted: the template no longer has the worker, CloudFormation's resource list still does.
          { ResourceType: 'AWS::ECS::TaskDefinition', PhysicalResourceId: arn('app-dev-worker-task-definition', 1) },
          { ResourceType: 'AWS::ECS::Service', PhysicalResourceId: 'arn:aws:ecs:eu-west-1:123456789012:service/c/web' }
        ]
      })
    ).toEqual({
      families: ['app-dev-web-release', 'app-dev-web-task-definition', 'app-dev-worker-task-definition'],
      cloudformationRevisions: [arn('app-dev-web-task-definition', 3), arn('app-dev-worker-task-definition', 1)]
    });
  });

  test('a stack without containers has none', () => {
    expect(
      taskDefinitionsOfStack({
        template: { Resources: { Function: { Type: 'AWS::Lambda::Function', Properties: {} } } } as never,
        resources: [{ ResourceType: 'AWS::Lambda::Function', PhysicalResourceId: 'app-dev-api' }]
      })
    ).toEqual({ families: [], cloudformationRevisions: [] });
    expect(taskDefinitionsOfStack({ template: undefined, resources: [] })).toEqual({
      families: [],
      cloudformationRevisions: []
    });
  });
});

describe('deregistering the revisions Stacktape registered for a stack', () => {
  test('deregisters the ACTIVE revisions tagged with the stack, and leaves CloudFormation its own', async () => {
    const { ecs, active } = fakeEcs([
      { arn: arn('app-dev-web-task-definition', 1), stackName: 'app-dev' },
      { arn: arn('app-dev-web-task-definition', 2), stackName: 'app-dev' },
      { arn: arn('app-dev-web-task-definition', 3), stackName: 'app-dev' },
      { arn: arn('app-dev-web-release', 4), stackName: 'app-dev' }
    ]);
    const result = await deregisterTaskDefinitionsOfStack({
      stackName: 'app-dev',
      families: ['app-dev-web-release', 'app-dev-web-task-definition'],
      cloudformationRevisions: [arn('app-dev-web-task-definition', 1)],
      ecs
    });
    expect(result).toEqual({
      deregistered: [
        arn('app-dev-web-release', 4),
        arn('app-dev-web-task-definition', 2),
        arn('app-dev-web-task-definition', 3)
      ],
      left: { families: [], revisions: [] }
    });
    expect([...active.keys()]).toEqual([arn('app-dev-web-task-definition', 1)]);
  });

  // Project `app` stage `dev` is the stack `app-dev`; project `app-dev` stage `x` is the stack `app-dev-x`. The service
  // `web` of `app-dev-x` and the service `x-web` of `app-dev` both get the family `app-dev-x-web-task-definition`.
  test('keeps the revisions of a stack with a similar name, also in a family it shares', async () => {
    const { ecs, active } = fakeEcs([
      { arn: arn('app-dev-web-task-definition', 1), stackName: 'app-dev' },
      { arn: arn('app-dev-web-task-definition-2', 1), stackName: 'app-dev' },
      { arn: arn('app-dev-x-web-task-definition', 5), stackName: 'app-dev-x' },
      { arn: arn('app-dev-x-web-task-definition', 6), stackName: 'app-dev' },
      { arn: arn('app-dev-web-task-definition', 7) }
    ]);
    const { deregistered } = await deregisterTaskDefinitionsOfStack({
      stackName: 'app-dev',
      families: ['app-dev-web-task-definition', 'app-dev-x-web-task-definition'],
      ecs
    });
    expect(deregistered).toEqual([arn('app-dev-web-task-definition', 1), arn('app-dev-x-web-task-definition', 6)]);
    expect([...active.keys()]).toEqual([
      // A family whose name only starts with one of the stack's families.
      arn('app-dev-web-task-definition-2', 1),
      // Another stack's revision in a family whose name both stacks produce.
      arn('app-dev-x-web-task-definition', 5),
      // No stack tag: nothing says it is this stack's.
      arn('app-dev-web-task-definition', 7)
    ]);
  });

  test('returns what AWS refused, and the warning names each revision and the command that removes it', async () => {
    const refused = arn('app-dev-web-task-definition', 2);
    const { ecs, deregistered } = fakeEcs(
      [
        { arn: arn('app-dev-web-task-definition', 1), stackName: 'app-dev' },
        { arn: refused, stackName: 'app-dev' }
      ],
      { refuse: [refused], refuseListing: ['app-dev-worker-task-definition'] }
    );
    const { left } = await deregisterTaskDefinitionsOfStack({
      stackName: 'app-dev',
      families: ['app-dev-web-task-definition', 'app-dev-worker-task-definition'],
      ecs
    });
    expect(deregistered).toEqual([arn('app-dev-web-task-definition', 1)]);
    expect(describeTaskDefinitionsLeft({ left, stackName: 'app-dev', region: 'eu-west-1' })).toBe(
      [
        'Could not deregister every ECS task definition revision that Stacktape registered for app-dev outside CloudFormation. They cost nothing and nothing uses them, but they stay ACTIVE in the AWS account.',
        `- ${refused} (AccessDeniedException: not authorized to perform ecs:DeregisterTaskDefinition)`,
        '- the revisions of family app-dev-worker-task-definition, which could not be listed (not authorized to perform ecs:ListTaskDefinitions)',
        'Deregister a revision with `aws ecs deregister-task-definition --region eu-west-1 --task-definition <ARN>`.',
        'List the ACTIVE revisions of a family with `aws ecs list-task-definitions --region eu-west-1 --status ACTIVE --family-prefix <family>`, and deregister those tagged stp:stack-name=app-dev.'
      ].join('\n')
    );
  });

  // ECS deregisters 20 revisions at once and then one a second, for the whole account.
  test('a stage with many revisions is told about the wait, and few calls run at once across its families', async () => {
    const families = ['app-dev-api-task-definition', 'app-dev-web-task-definition', 'app-dev-worker-task-definition'];
    const { ecs, active } = fakeEcs(
      families.flatMap((family) =>
        Array.from({ length: 12 }, (_, index) => ({ arn: arn(family, index + 1), stackName: 'app-dev' }))
      )
    );
    let running = 0;
    let mostRunning = 0;
    const deregister = ecs.deregisterTaskDefinition;
    ecs.deregisterTaskDefinition = async (input) => {
      mostRunning = Math.max(mostRunning, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      await deregister(input);
      running--;
    };
    const announced: number[] = [];
    const { deregistered, left } = await deregisterTaskDefinitionsOfStack({
      stackName: 'app-dev',
      families,
      cloudformationRevisions: families.map((family) => arn(family, 1)),
      ecs,
      onSlow: (revisionCount) => announced.push(revisionCount)
    });
    expect(deregistered).toHaveLength(33);
    expect(left).toEqual({ families: [], revisions: [] });
    expect([...active.keys()]).toEqual(families.map((family) => arn(family, 1)));
    expect(announced).toEqual([33]);
    expect(mostRunning).toBe(5);
    expect(describeSlowDeregistration(33)).toBe(
      'Deregistering 33 ECS task definition revisions that earlier deploys registered. AWS takes about one per second, so this takes about 1 min.'
    );
  });

  test('a stage with few revisions is told nothing', async () => {
    const { ecs } = fakeEcs(
      Array.from({ length: 20 }, (_, index) => ({
        arn: arn('app-dev-web-task-definition', index + 1),
        stackName: 'app-dev'
      }))
    );
    const announced: number[] = [];
    const { deregistered } = await deregisterTaskDefinitionsOfStack({
      stackName: 'app-dev',
      families: ['app-dev-web-task-definition'],
      ecs,
      onSlow: (revisionCount) => announced.push(revisionCount)
    });
    expect(deregistered).toHaveLength(20);
    expect(announced).toEqual([]);
  });

  test('nothing left means no warning', () => {
    expect(
      describeTaskDefinitionsLeft({ left: { families: [], revisions: [] }, stackName: 'app-dev', region: 'eu-west-1' })
    ).toBeUndefined();
  });
});
