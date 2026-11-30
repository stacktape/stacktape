import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { CliError } from '@utils/errors';

const isDurable = (template: CloudFormationTemplate | undefined, logicalId: string) =>
  Boolean((template?.Resources?.[logicalId]?.Properties as { DurableConfig?: unknown } | undefined)?.DurableConfig);

/**
 * AWS cannot add durable execution to an existing function, and CloudFormation tries exactly that when a deployed
 * `function` becomes a `durable-workflow` under the same name (and the reverse when it goes back). The deploy would fail
 * minutes in and roll back, so it is refused before anything changes.
 */
export const validateDurableConfigTransitions = ({
  previousTemplate,
  candidateTemplate,
  getResourceName
}: {
  previousTemplate: CloudFormationTemplate | undefined;
  candidateTemplate: CloudFormationTemplate;
  /** The Stacktape resource that owns a CloudFormation resource. */
  getResourceName: (logicalId: string) => string | undefined;
}) => {
  for (const [logicalId, resource] of Object.entries(candidateTemplate.Resources)) {
    if (resource.Type !== 'AWS::Lambda::Function') continue;
    const previous = previousTemplate?.Resources?.[logicalId];
    if (previous?.Type !== 'AWS::Lambda::Function') continue;
    const wasDurable = isDurable(previousTemplate, logicalId);
    const durable = isDurable(candidateTemplate, logicalId);
    if (wasDurable === durable) continue;
    const name = getResourceName(logicalId) ?? logicalId;
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_DURABLE_WORKFLOW_TYPE_CHANGED',
      message: durable
        ? `\`${name}\` is deployed as a function and is now a durable workflow. AWS cannot make an existing function durable.`
        : `\`${name}\` is deployed as a durable workflow and is now a function. AWS cannot remove durable execution from a function.`,
      hints: [
        `Rename the resource, for example to \`${name}${durable ? 'Workflow' : 'Function'}\`. The deploy then creates it and deletes the old one${
          durable ? '' : ', which ends its runs in progress'
        }.`,
        'Update the code that refers to the old name, such as `STP_*` environment variables from `connectTo`.'
      ]
    });
  }
};
