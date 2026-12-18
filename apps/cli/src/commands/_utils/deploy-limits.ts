/**
 * In an AWS account connected with deploy limits, roles deployed without the connection's permissions boundary get it in
 * a step of their own before the deploy (see `getTemplateBeforeBoundary` of the stack manager). The deploy can then roll
 * back to a template that has it.
 */
export const addBoundaryToDeployedRoles = async ({
  deploymentArtifacts,
  stack,
  tui
}: {
  deploymentArtifacts: {
    uploadPreviewTemplate: (input: {
      body: string;
    }) => Promise<{ templateUrl: string; deleteTemplate: () => Promise<unknown> }>;
  };
  stack: {
    getTemplateBeforeBoundary: () => { template: object; roles: string[] } | undefined;
    deployStack: (
      templateUrl: string,
      options: { finishWhenCleanupStarts: boolean; disableRollback?: boolean }
    ) => Promise<unknown>;
  };
  tui: { info: (message: string) => void };
}) => {
  const beforeBoundary = stack.getTemplateBeforeBoundary();
  if (!beforeBoundary) return;
  const count = beforeBoundary.roles.length;
  tui.info(
    `This AWS account is connected with deploy limits. Adding them to ${count === 1 ? '1 existing IAM role' : `${count} existing IAM roles`} of this stack first. This happens once per stack.`
  );
  const { templateUrl, deleteTemplate } = await deploymentArtifacts.uploadPreviewTemplate({
    body: JSON.stringify(beforeBoundary.template)
  });
  try {
    await stack.deployStack(templateUrl, { finishWhenCleanupStarts: false, disableRollback: true });
  } finally {
    await deleteTemplate();
  }
};
