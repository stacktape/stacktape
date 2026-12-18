import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { tagNames } from '@stacktape/naming/tag-names';
import { chunkArray } from '@utils/misc';

/**
 * A fast deployment registers a container service's new task definition revision with the ECS API, outside
 * CloudFormation (`updateEcsService` in `cw-deployment.ts`), and so does a release command that runs in one
 * (`registerReleaseTaskDefinition`). CloudFormation deregisters only the revisions it registered itself, so without this
 * the others would stay ACTIVE after the stack is gone.
 */

type StackResource = { ResourceType?: string; PhysicalResourceId?: string };

export type TaskDefinitionApi = {
  listActiveTaskDefinitions: (input: { familyPrefix: string }) => Promise<string[]>;
  getTaskDefinitionTags: (input: { taskDefinitionArn: string }) => Promise<{ key?: string; value?: string }[]>;
  deregisterTaskDefinition: (input: { taskDefinitionArn: string }) => Promise<void>;
};

export type TaskDefinitionsLeft = {
  /** Families whose revisions could not be listed. */
  families: { family: string; error: string }[];
  /** Revisions that could not be checked or deregistered. */
  revisions: { taskDefinitionArn: string; error: string }[];
};

/** `arn:aws:ecs:eu-west-1:123456789012:task-definition/my-stack-web-task-definition:7` → `my-stack-web-task-definition` */
export const familyOfTaskDefinitionArn = (taskDefinitionArn: string) =>
  /:task-definition\/(.+):\d+$/.exec(taskDefinitionArn)?.[1];

const TASK_DEFINITION_TYPE = 'AWS::ECS::TaskDefinition';

/**
 * The task definition families of a stack, from its own template and resources, and the revisions CloudFormation
 * registered, which CloudFormation deregisters itself. Read before the stack is deleted: a delete empties both.
 */
export const taskDefinitionsOfStack = ({
  template,
  resources
}: {
  template: Pick<CloudFormationTemplate, 'Resources'> | undefined;
  resources: StackResource[];
}) => {
  const families = new Set<string>();
  for (const resource of Object.values(
    (template?.Resources ?? {}) as Record<string, { Type?: string; Properties?: { Family?: unknown } }>
  )) {
    const family = resource?.Type === TASK_DEFINITION_TYPE ? resource.Properties?.Family : undefined;
    if (typeof family === 'string' && family) families.add(family);
  }
  const cloudformationRevisions = resources
    .filter(({ ResourceType, PhysicalResourceId }) => ResourceType === TASK_DEFINITION_TYPE && PhysicalResourceId)
    .map(({ PhysicalResourceId }) => PhysicalResourceId!);
  for (const arn of cloudformationRevisions) {
    const family = familyOfTaskDefinitionArn(arn);
    if (family) families.add(family);
  }
  return { families: [...families].sort(), cloudformationRevisions };
};

/**
 * ECS lets an account deregister this many revisions at once and then one a second
 * (https://docs.aws.amazon.com/AmazonECS/latest/APIReference/request-throttling.html).
 */
export const TASK_DEFINITION_DEREGISTER_BURST = 20;

/** A few calls at a time: more only wait for the rate limit, and each can wait only so long before it gives up. */
const CALLS_AT_ONCE = 5;

/**
 * Deregisters the ACTIVE revisions of the stack's families that Stacktape registered for this stack outside
 * CloudFormation. A revision counts only when its family is exactly one of `families` (AWS lists families by prefix) and
 * its `stp:stack-name` tag is the stack's name, so a stack with a similar name, or a family name another stack shares,
 * keeps its revisions. The revisions CloudFormation registered are left to it. A stage that had many fast deployments
 * has many revisions and ECS takes about one a second, so `onSlow` gets their number before that wait starts. Never
 * throws: what it could not do is returned.
 */
export const deregisterTaskDefinitionsOfStack = async ({
  stackName,
  families,
  cloudformationRevisions = [],
  ecs,
  onSlow
}: {
  stackName: string;
  families: string[];
  cloudformationRevisions?: string[];
  ecs: TaskDefinitionApi;
  onSlow?: (revisionCount: number) => void;
}): Promise<{ deregistered: string[]; left: TaskDefinitionsLeft }> => {
  const deregistered: string[] = [];
  const left: TaskDefinitionsLeft = { families: [], revisions: [] };
  const keep = new Set(cloudformationRevisions);
  const inFamilies = (
    await Promise.all(
      families.map(async (family) => {
        try {
          return (await ecs.listActiveTaskDefinitions({ familyPrefix: family })).filter(
            (arn) => familyOfTaskDefinitionArn(arn) === family && !keep.has(arn)
          );
        } catch (error) {
          left.families.push({ family, error: errorMessage(error) });
          return [];
        }
      })
    )
  ).flat();
  const ofStack: string[] = [];
  for (const batch of chunkArray(inFamilies, CALLS_AT_ONCE)) {
    await Promise.all(
      batch.map(async (taskDefinitionArn) => {
        try {
          const tags = await ecs.getTaskDefinitionTags({ taskDefinitionArn });
          if (tags.some(({ key, value }) => key === tagNames.stackName() && value === stackName)) {
            ofStack.push(taskDefinitionArn);
          }
        } catch (error) {
          left.revisions.push({ taskDefinitionArn, error: errorMessage(error) });
        }
      })
    );
  }
  if (ofStack.length > TASK_DEFINITION_DEREGISTER_BURST) onSlow?.(ofStack.length);
  // Across all families, not per family: the rate limit is the account's.
  for (const batch of chunkArray(ofStack, CALLS_AT_ONCE)) {
    await Promise.all(
      batch.map(async (taskDefinitionArn) => {
        try {
          await ecs.deregisterTaskDefinition({ taskDefinitionArn });
          deregistered.push(taskDefinitionArn);
        } catch (error) {
          left.revisions.push({ taskDefinitionArn, error: errorMessage(error) });
        }
      })
    );
  }
  return { deregistered: deregistered.sort(), left };
};

/** What `onSlow` prints. Past the first revisions ECS takes about one a second; retries after a refusal lose some of it. */
export const describeSlowDeregistration = (revisionCount: number) =>
  `Deregistering ${revisionCount} ECS task definition revisions that earlier deploys registered. AWS takes about one per second, so this takes about ${Math.ceil((revisionCount - TASK_DEFINITION_DEREGISTER_BURST) / 45)} min.`;

const errorMessage = (error: unknown) =>
  error instanceof Error ? `${error.name === 'Error' ? '' : `${error.name}: `}${error.message}` : String(error);

/** The warning for what `deregisterTaskDefinitionsOfStack` left, with the commands that finish it. */
export const describeTaskDefinitionsLeft = ({
  left,
  stackName,
  region
}: {
  left: TaskDefinitionsLeft;
  stackName: string;
  region: string;
}) => {
  if (!left.families.length && !left.revisions.length) return undefined;
  const lines = [
    `Could not deregister every ECS task definition revision that Stacktape registered for ${stackName} outside CloudFormation. They cost nothing and nothing uses them, but they stay ACTIVE in the AWS account.`
  ];
  for (const { taskDefinitionArn, error } of left.revisions) {
    lines.push(`- ${taskDefinitionArn} (${error})`);
  }
  for (const { family, error } of left.families) {
    lines.push(`- the revisions of family ${family}, which could not be listed (${error})`);
  }
  if (left.revisions.length) {
    lines.push(
      `Deregister a revision with \`aws ecs deregister-task-definition --region ${region} --task-definition <ARN>\`.`
    );
  }
  if (left.families.length) {
    lines.push(
      `List the ACTIVE revisions of a family with \`aws ecs list-task-definitions --region ${region} --status ACTIVE --family-prefix <family>\`, and deregister those tagged ${tagNames.stackName()}=${stackName}.`
    );
  }
  return lines.join('\n');
};
