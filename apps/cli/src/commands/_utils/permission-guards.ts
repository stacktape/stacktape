import { isProductionStageName } from '@stacktape/console-api/stages';
import { CliError } from '@utils/errors';

type GuardContext = {
  role?: string;
  permissions?: string[];
  projects?: Array<{ name: string }>;
};

export const isProductionStage = (stage?: string) => isProductionStageName(stage || '');

export const getRequiredDeletePermission = ({ stage }: { stage?: string }) => {
  return isProductionStage(stage) ? 'deployments:delete-production' : 'deployments:delete-non-production';
};

export const assertPermission = ({
  permission,
  reason,
  permissions,
  role
}: {
  permission: string;
  reason: string;
  permissions?: string[];
  role?: string;
}) => {
  if (permissions?.includes(permission)) return;
  throw new CliError({
    category: 'CLI',
    code: 'CLI_PERMISSION_DENIED',
    message: `Permission denied: ${reason}`,
    hints: `Required permission: \`${permission}\`. Current role: \`${role || 'UNKNOWN'}\`. Run \`stacktape whoami\` to inspect effective access.`
  });
};

export const assertScopedProjectAccess = ({
  role,
  projectName,
  projects
}: {
  role?: string;
  projectName?: string;
  projects?: Array<{ name: string }>;
}) => {
  if (!role || role === 'OWNER' || role === 'ADMIN') return;
  if (!projectName) return;
  const hasAccess = (projects || []).some(({ name }) => name === projectName);
  if (hasAccess) return;
  throw new CliError({
    category: 'CLI',
    code: 'CLI_PROJECT_ACCESS_DENIED',
    message: `Permission denied: You do not have access to project \`${projectName}\`.`,
    hints: `Run \`stacktape whoami\` to view projects accessible to role \`${role}\`.`
  });
};

export const assertCommandPermissions = ({
  command,
  stage,
  projectName,
  role,
  permissions,
  projects
}: {
  command: string;
  stage?: string;
  projectName?: string;
} & GuardContext) => {
  if (command === 'deploy') {
    assertPermission({
      permission: 'deployments:deploy',
      reason: 'deploy operation is not allowed for your role.',
      role,
      permissions
    });
    assertScopedProjectAccess({ role, projectName, projects });
    return;
  }

  if (command.startsWith('workflow:')) {
    // The Console's run actions need `resources:manage`; reading runs needs access to the project.
    if (command !== 'workflow:runs' && command !== 'workflow:show') {
      assertPermission({
        permission: 'resources:manage',
        reason: 'changing workflow runs is not allowed for your role.',
        role,
        permissions
      });
    }
    assertScopedProjectAccess({ role, projectName, projects });
    return;
  }

  if (command === 'database:approve' || command === 'database:reject') {
    // The Console's Approve and Refuse of a proposed database move, which need `resources:manage`.
    assertPermission({
      permission: 'resources:manage',
      reason: 'answering a database move that autoResize proposed is not allowed for your role.',
      role,
      permissions
    });
    assertScopedProjectAccess({ role, projectName, projects });
    return;
  }

  if (command.startsWith('spend:')) {
    // Approving, refusing and undoing a stop are the Console's stop actions, which need `resources:manage`.
    if (command !== 'spend:list') {
      assertPermission({
        permission: 'resources:manage',
        reason: 'changing stops by spend protection is not allowed for your role.',
        role,
        permissions
      });
    }
    assertScopedProjectAccess({ role, projectName, projects });
    return;
  }

  if (command !== 'delete') return;
  const requiredPermission = getRequiredDeletePermission({ stage });
  assertPermission({
    permission: requiredPermission,
    reason: `delete operation for stage "${stage}" is not allowed for your role.`,
    role,
    permissions
  });
  assertScopedProjectAccess({ role, projectName, projects });
};
