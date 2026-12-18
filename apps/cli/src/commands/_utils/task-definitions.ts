import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { tagNames } from '@stacktape/naming/tag-names';
import { chunkArray } from '@utils/misc';

/**
 * A fast deployment registers a container service's new task definition revision with the ECS API, outside
 * CloudFormation (`updateEcsService` in `cw-deployment.ts`), and so does a release command that runs in one
 * (`registerReleaseTaskDefinition`). CloudFormation deregisters only the revisions it registered itself, so without this
 * the others would stay ACTIVE after the stack is gone, with the containers' configuration and environment variable
 * values readable in the account.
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
 * Deregisters the ACTIVE revisions of the stack's families that Stacktape registered for this stack outside
 * CloudFormation. A revision counts only when its family is exactly one of `families` (AWS lists families by prefix) and
 * its `stp:stack-name` tag is the stack's name, so a stack with a similar name, or a family name another stack shares,
 * keeps its revisions. The revisions CloudFormation registered are left to it. Never throws: what it could not do is
 * returned.
 */
export const deregisterTaskDefinitionsOfStack = async ({
  stackName,
  families,
  cloudformationRevisions = [],
  ecs
}: {
  stackName: string;
  families: string[];
  cloudformationRevisions?: string[];
  ecs: TaskDefinitionApi;
}): Promise<{ deregistered: string[]; left: TaskDefinitionsLeft }> => {
  const deregistered: string[] = [];
  const left: TaskDefinitionsLeft = { families: [], revisions: [] };
  const keep = new Set(cloudformationRevisions);
  await Promise.all(
    families.map(async (family) => {
      let revisions: string[];
      try {
        revisions = (await ecs.listActiveTaskDefinitions({ familyPrefix: family })).filter(
          (arn) => familyOfTaskDefinitionArn(arn) === family && !keep.has(arn)
        );
      } catch (error) {
        left.families.push({ family, error: errorMessage(error) });
        return;
      }
      // A family can have many revisions; a few at a time stay within ECS's request rate.
      for (const batch of chunkArray(revisions, 5)) {
        await Promise.all(
          batch.map(async (taskDefinitionArn) => {
            try {
              const tags = await ecs.getTaskDefinitionTags({ taskDefinitionArn });
              if (!tags.some(({ key, value }) => key === tagNames.stackName() && value === stackName)) return;
              await ecs.deregisterTaskDefinition({ taskDefinitionArn });
              deregistered.push(taskDefinitionArn);
            } catch (error) {
              left.revisions.push({ taskDefinitionArn, error: errorMessage(error) });
            }
          })
        );
      }
    })
  );
  return { deregistered: deregistered.sort(), left };
};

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
    `Could not deregister every ECS task definition revision that Stacktape registered for ${stackName} outside CloudFormation. They cost nothing, but they keep the containers' configuration, including environment variable values, readable in the AWS account.`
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
