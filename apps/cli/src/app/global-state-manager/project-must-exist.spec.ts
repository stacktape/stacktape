import { expect, test } from 'bun:test';
import { GlobalStateManager } from '@application-services/global-state-manager';

/** A signed-in organization whose projects do not include the one the command names. */
const signedIn = (args: Record<string, unknown>) => {
  const manager = new GlobalStateManager();
  manager.rawCommands = ['workflow:runs'];
  manager.rawArgs = { region: 'eu-west-1', stage: 'prod', ...args } as never;
  manager.organizationData = { id: 'org-1', name: 'acme' } as never;
  manager.projects = [{ id: 'project-1', name: 'billing' }] as never;
  return manager;
};

// A read-only MCP call (workflow runs) in a checkout whose config declares a project the organization lacks must not
// create that project.
test.each([
  ['declared in the config', {}, 'shop'],
  ['given with --projectName', { projectName: 'shop' }, undefined],
  ['given with --projectName and --yes', { projectName: 'shop', autoConfirmOperation: true }, undefined]
])('a missing project %s is refused, not created', async (_, args, configProjectName) => {
  const manager = signedIn(args);
  const error = await manager
    .loadTargetStackInfo({ configProjectName, allowProjectCreation: false })
    .catch((caught: unknown) => caught);
  expect(error).toMatchObject({
    code: 'PROJECT_NOT_FOUND',
    message: 'Project "shop" does not exist in organization acme.'
  });
});

test('an existing project still resolves', async () => {
  const manager = signedIn({ projectName: 'billing' });
  manager.localTargetAwsAccount = { awsAccountId: '123456789012' } as never;
  await manager.loadTargetStackInfo({ allowProjectCreation: false });
  expect(manager.targetStack?.projectName).toBe('billing');
});
