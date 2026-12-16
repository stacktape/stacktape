import { classifyStage } from './stages.js';

export const CONSOLE_ROLES = ['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER', 'MEMBER'] as const;
export type ConsoleRole = (typeof CONSOLE_ROLES)[number];

export const PERMISSIONS = [
  'org:delete',
  'org:manage-billing',
  'org:view-billing',
  'org:manage-aws-accounts',
  'org:manage-guardrails',
  'org:manage-integrations',
  'org:manage-alert-channels',
  'org:manage-alarms',
  'org:manage-notifications',
  'org:manage-budgets',
  'org:manage-runner-settings',
  'members:invite',
  'members:remove',
  'members:update-role',
  'members:assign-projects',
  'members:view',
  'audit-log:view',
  'sso:manage',
  'projects:create',
  'projects:delete',
  'projects:update-settings',
  'projects:view',
  'resources:manage',
  'deployments:deploy',
  'deployments:delete-production',
  'deployments:delete-non-production',
  'deployments:rollback',
  'deployments:run-scripts',
  'gitops:manage-configs',
  'gitops:manage-providers',
  'secrets:manage',
  'secrets:view',
  'ssm-params:manage',
  'ssm-params:view',
  'domains:manage',
  'issues:view',
  'issues:manage',
  'incidents:view',
  'incidents:manage',
  'observability:view',
  'security:view',
  'security:manage',
  'debug:interactive-sessions',
  'api-keys:manage-own',
  'api-keys:view-all',
  'api-keys:revoke-all',
  'api-keys:manage-organization'
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<Exclude<ConsoleRole, 'MEMBER'>, ReadonlySet<Permission>> = {
  OWNER: new Set(PERMISSIONS),
  // Owners alone delete the organization and set up single sign-on: a broken identity provider could lock the
  // organization out, and only Owners stay exempt from its enforcement.
  ADMIN: new Set(PERMISSIONS.filter((permission) => permission !== 'org:delete' && permission !== 'sso:manage')),
  DEVELOPER: new Set([
    'projects:update-settings',
    'projects:view',
    'resources:manage',
    'deployments:deploy',
    'deployments:delete-non-production',
    'deployments:rollback',
    'deployments:run-scripts',
    'gitops:manage-configs',
    'secrets:manage',
    'secrets:view',
    'ssm-params:manage',
    'ssm-params:view',
    'domains:manage',
    'issues:view',
    'issues:manage',
    'incidents:view',
    'incidents:manage',
    'observability:view',
    'security:view',
    'security:manage',
    'debug:interactive-sessions',
    'api-keys:manage-own',
    'members:view'
  ]),
  VIEWER: new Set([
    'projects:view',
    'issues:view',
    'incidents:view',
    'observability:view',
    'security:view',
    'members:view'
  ])
};

export const getPermissionsForRole = (role: ConsoleRole): ReadonlySet<Permission> =>
  role === 'MEMBER' ? ROLE_PERMISSIONS.DEVELOPER : ROLE_PERMISSIONS[role];

export const roleHasPermission = (role: ConsoleRole, permission: Permission): boolean =>
  getPermissionsForRole(role).has(permission);

/**
 * The permission that deleting a stage needs. The Console, its API and the CLI all decide with this one function, from
 * the stage's own classification: what the deployed config declares, then the type chosen in the Console, then the name.
 */
export const getRequiredDeletePermission = (stage: Parameters<typeof classifyStage>[0]) =>
  classifyStage(stage).isProduction ? 'deployments:delete-production' : 'deployments:delete-non-production';

export const UNSCOPED_ROLES = ['OWNER', 'ADMIN'] as const satisfies readonly ConsoleRole[];
const unscopedRoleSet: ReadonlySet<ConsoleRole> = new Set(UNSCOPED_ROLES);

export const isAlwaysUnscopedRole = (role: ConsoleRole): boolean => unscopedRoleSet.has(role);
export const isProjectScopableRole = (role: ConsoleRole): boolean => !isAlwaysUnscopedRole(role) && role !== 'MEMBER';

export const ROLE_HIERARCHY = ['VIEWER', 'DEVELOPER', 'ADMIN', 'OWNER'] as const satisfies readonly ConsoleRole[];

export const getRoleLevel = (role: ConsoleRole): number =>
  ROLE_HIERARCHY.indexOf(role === 'MEMBER' ? 'DEVELOPER' : role);

export const ASSIGNABLE_ROLES = ['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'] as const satisfies readonly ConsoleRole[];
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/** What each role can do, as the role menus say it. Keep it true to `ROLE_PERMISSIONS` and the Owner-only checks. */
export const ROLE_DESCRIPTIONS: Record<AssignableRole, string> = {
  OWNER: 'Everything. Only Owners delete the organization, set up SSO and make others Owners.',
  ADMIN: 'All projects, AWS accounts and settings, except deleting the organization, SSO and changing Owners.',
  DEVELOPER: 'Deploys, rolls back and deletes non-production stages. Manages secrets and incidents.',
  VIEWER: 'Read-only: projects, deploys, logs, metrics and incidents.'
};
