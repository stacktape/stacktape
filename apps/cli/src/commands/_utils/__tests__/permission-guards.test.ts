import { expect, test } from 'bun:test';
import { assertCommandPermissions } from '../permission-guards';
import { CliError } from '@utils/errors';
import type { ProjectWithStageTypes } from '@domain-services/config-manager/utils/console-stage-type';

// These are CLI admission rules. Console HTTP scenarios enforce server authorization but cannot catch a
// CLI choosing the wrong deletion permission, skipping project admission, or losing its actionable error.
const checkError = (call: () => void, code: string, detail: string) => {
  try {
    call();
    expect.unreachable('Expected the command to be denied');
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(CliError);
    if (!(error instanceof CliError)) throw error;
    expect(error.code).toBe(code);
    expect(`${error.message}\n${error.hints.join('\n')}`).toContain(detail);
  }
};
const base = { role: 'DEVELOPER', projectName: 'shop', projects: [{ name: 'shop' }] };

test('delete chooses the permission for the actual stage, including production aliases and missing stages', () => {
  for (const [stage, production] of [
    ['prod', true],
    ['production', true],
    ['  PRODUCTION  ', true],
    ['prd', true],
    ['live', true],
    ['prod-eu', true],
    ['client-a-prod', true],
    ['pre-prod', false],
    ['prod-test', false],
    ['pr-12-prod', false],
    ['feature-live', false],
    ['e2e-prod', false],
    ['ci-prod', false],
    ['dev', false],
    [undefined, false]
  ] as const) {
    const required = production ? 'deployments:delete-production' : 'deployments:delete-non-production';
    const wrong = production ? 'deployments:delete-non-production' : 'deployments:delete-production';
    checkError(
      () => assertCommandPermissions({ ...base, command: 'delete', stage, permissions: [wrong] }),
      'CLI_PERMISSION_DENIED',
      required
    );
    expect(() =>
      assertCommandPermissions({ ...base, command: 'delete', stage, permissions: [required] })
    ).not.toThrow();
  }
});

test('delete follows the stage type of the last deploy, then the one chosen in the Console, then the name', () => {
  const projects: ProjectWithStageTypes[] = [
    {
      name: 'shop',
      deployedStageTypes: { main: 'production', prod: 'non-production' },
      consoleStageTypes: { main: 'non-production', blue: 'production', live: 'non-production' }
    },
    { name: 'billing', deployedStageTypes: { dev: 'production' } }
  ];
  for (const [stage, production] of [
    ['main', true],
    ['prod', false],
    ['blue', true],
    ['live', false],
    ['production', true],
    ['dev', false],
    ['constructor', false]
  ] as const) {
    const call = () =>
      assertCommandPermissions({
        ...base,
        projects,
        command: 'delete',
        stage,
        permissions: ['deployments:delete-non-production']
      });
    if (production) {
      checkError(call, 'CLI_PERMISSION_DENIED', `only an Owner or Admin can delete production stage "${stage}"`);
    } else {
      expect(call).not.toThrow();
    }
  }
});

test('deploy and delete require permission before admitting a scoped project', () => {
  for (const [command, permission] of [
    ['deploy', 'deployments:deploy'],
    ['delete', 'deployments:delete-non-production']
  ] as const) {
    checkError(
      () => assertCommandPermissions({ ...base, command, stage: 'dev', permissions: [], projects: [] }),
      'CLI_PERMISSION_DENIED',
      permission
    );
    for (const projectName of ['billing', 'Shop']) {
      checkError(
        () => assertCommandPermissions({ ...base, command, stage: 'dev', projectName, permissions: [permission] }),
        'CLI_PROJECT_ACCESS_DENIED',
        projectName
      );
    }
    expect(() => assertCommandPermissions({ ...base, command, stage: 'dev', permissions: [permission] })).not.toThrow();
  }
});

test('owners and admins are unscoped, and incomplete admission context preserves its existing fallback', () => {
  for (const role of ['OWNER', 'ADMIN', undefined]) {
    expect(() =>
      assertCommandPermissions({
        command: 'deploy',
        role,
        projectName: 'billing',
        projects: [],
        permissions: ['deployments:deploy']
      })
    ).not.toThrow();
  }
  expect(() =>
    assertCommandPermissions({
      command: 'deploy',
      role: 'DEVELOPER',
      projects: [],
      permissions: ['deployments:deploy']
    })
  ).not.toThrow();
  checkError(() => assertCommandPermissions({ command: 'deploy' }), 'CLI_PERMISSION_DENIED', 'UNKNOWN');
  // Commands other than deploy, delete and the workflow run commands ask nothing of the role.
  expect(() =>
    assertCommandPermissions({ command: 'project:list', role: 'VIEWER', permissions: [], projects: [] })
  ).not.toThrow();
});

test('workflow run commands: changing a run needs resources:manage and the project, like the Console actions', () => {
  const developer = { role: 'DEVELOPER', permissions: ['resources:manage'], projects: [{ name: 'shop' }] };
  const viewer = { role: 'VIEWER', permissions: ['projects:view'], projects: [{ name: 'shop' }] };
  expect(() => assertCommandPermissions({ command: 'workflow:stop', projectName: 'shop', ...developer })).not.toThrow();
  checkError(
    () => assertCommandPermissions({ command: 'workflow:stop', projectName: 'shop', ...viewer }),
    'CLI_PERMISSION_DENIED',
    'changing workflow runs is not allowed'
  );
  expect(() => assertCommandPermissions({ command: 'workflow:show', projectName: 'shop', ...viewer })).not.toThrow();
  checkError(
    () => assertCommandPermissions({ command: 'workflow:show', projectName: 'billing', ...viewer }),
    'CLI_PROJECT_ACCESS_DENIED',
    'do not have access to project'
  );
});
