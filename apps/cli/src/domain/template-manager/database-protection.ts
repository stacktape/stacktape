import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { tuiManager } from '@application-services/tui-manager';
import { configManager } from '@domain-services/config-manager';
import { mayRemoveDatabaseProtection } from '@domain-services/config-manager/utils/database-deletion-protection';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { ExpectedError } from '@utils/errors';

type TemplateResource = { Type?: string; Properties?: Record<string, unknown> };

export const refTarget = (value: unknown) =>
  value && typeof value === 'object' && 'Ref' in value && typeof value.Ref === 'string' ? value.Ref : undefined;

/** The logical IDs a resource refers to through `Ref` or `Fn::GetAtt`, anywhere in it. */
const referencedLogicalIds = (value: unknown, found = new Set<string>()) => {
  if (Array.isArray(value)) {
    for (const item of value) referencedLogicalIds(item, found);
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key === 'Ref' && typeof child === 'string' && !child.startsWith('AWS::')) found.add(child);
      else if (key === 'Fn::GetAtt' && Array.isArray(child) && typeof child[0] === 'string') found.add(child[0]);
      else referencedLogicalIds(child, found);
    }
  }
  return found;
};

/** The database a Stacktape deletion-protection custom resource protects, by its logical ID. */
const protectedDatabaseOf = (resource: TemplateResource | undefined) => {
  const target = resource?.Properties?.setDatabaseDeletionProtection as
    | { instanceId?: unknown; clusterId?: unknown }
    | undefined;
  return target ? (refTarget(target.instanceId) ?? refTarget(target.clusterId)) : undefined;
};

/**
 * The one rule every change of a stack's template goes through (deploy, dev and rollback): a database that is
 * protected now keeps its protection unless the command may remove it. `mayRemove` gets the logical ID of the
 * protection resource (`mayRemoveDatabaseProtection` decides from the config). Removing the protection resource makes
 * its handler turn deletion protection off in RDS, so a kept one is put back into `template` as it is deployed.
 * Returns the logical IDs of the protection resources it kept, for the command's output.
 */
export const keepDeployedDatabaseProtection = ({
  template,
  deployedTemplate,
  mayRemove
}: {
  template: Pick<CloudFormationTemplate, 'Resources'>;
  deployedTemplate: Pick<CloudFormationTemplate, 'Resources'> | undefined;
  mayRemove: (protectionLogicalId: string) => boolean;
}): string[] => {
  const kept: string[] = [];
  const deployed = (deployedTemplate?.Resources ?? {}) as Record<string, TemplateResource>;
  const candidate = template.Resources as Record<string, TemplateResource>;
  for (const [logicalId, resource] of Object.entries(deployed)) {
    const database = protectedDatabaseOf(resource);
    // Still protected by the new template, or the database itself goes away with it (a deploy cannot do that to a
    // protected database: RDS refuses).
    if (!database || Object.hasOwn(candidate, logicalId) || !Object.hasOwn(candidate, database)) continue;
    if (mayRemove(logicalId)) continue;
    const missing = [...referencedLogicalIds(resource)].filter((id) => !Object.hasOwn(candidate, id));
    if (missing.length) {
      throw new ExpectedError(
        'CONFIG',
        `This change would turn off deletion protection on the database behind ${database}, and Stacktape cannot keep it (the new template has no ${missing.join(', ')}).`,
        'Set `stackConfig.stageType: non-production` or `deletionProtection: false` on the database to remove its protection on purpose.'
      );
    }
    candidate[logicalId] = structuredClone(resource) as never;
    kept.push(logicalId);
  }
  return kept;
};

/**
 * `keepDeployedDatabaseProtection` for the running command: the config (when the command has one) and the stage's types
 * decide with `mayRemoveDatabaseProtection`, and every kept protection is named in the output.
 */
export const keepDatabaseProtectionForCommand = ({
  template,
  deployedTemplate
}: {
  template: Pick<CloudFormationTemplate, 'Resources'>;
  deployedTemplate: Pick<CloudFormationTemplate, 'Resources'> | undefined;
}) => {
  const databases = new Map(
    (configManager.config?.resources ? configManager.databases : []).map((database) => [
      cfLogicalNames.customResourceDatabaseDeletionProtection(database.name),
      database
    ])
  );
  const kept = keepDeployedDatabaseProtection({
    template,
    deployedTemplate,
    mayRemove: (protectionLogicalId) => {
      const database = databases.get(protectionLogicalId);
      return mayRemoveDatabaseProtection({
        deletionProtection:
          database && 'deletionProtectionSetting' in database ? database.deletionProtectionSetting : undefined,
        known: !!database,
        explicitStageType: configManager.config ? configManager.stackConfig.stageType : undefined,
        consoleStageType: configManager.consoleStageType
      });
    }
  });
  for (const logicalId of kept) {
    const name = databases.get(logicalId)?.name ?? logicalId;
    tuiManager.info(
      `Kept deletion protection on database ${name}. It is removed only when \`deletionProtection\` is \`false\`, or with \`deletionProtection: production\` when \`stackConfig.stageType\` or the type chosen in the Stacktape Console says this stage is not production.`
    );
  }
  return kept;
};
