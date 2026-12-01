import { inferStageNameKind, type StageType } from '@stacktape/console-api/stages';

/**
 * Whether a database's `deletionProtection` protects it on this stage.
 *
 * `'production'` protects every stage except one known not to be production: the config's `stackConfig.stageType`
 * decides, then the type chosen when the stage was created in the Stacktape Console, then the stage name. A name that
 * says neither (`main`, `acme`) is protected, because leaving a production database unprotected is the mistake that
 * cannot be undone.
 */
export const resolveDatabaseDeletionProtection = ({
  deletionProtection,
  stageName,
  explicitStageType,
  consoleStageType
}: {
  deletionProtection: boolean | 'production' | undefined;
  stageName: string;
  explicitStageType?: StageType;
  consoleStageType?: StageType;
}): boolean => {
  if (deletionProtection !== 'production') return !!deletionProtection;
  const stageType =
    explicitStageType ??
    consoleStageType ??
    (inferStageNameKind(stageName) === 'non-production' ? 'non-production' : 'production');
  return stageType === 'production';
};
