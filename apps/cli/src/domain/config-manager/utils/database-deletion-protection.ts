import { inferStageNameKind, type StageType } from '@stacktape/console-api/stages';

type ProtectionSetting = boolean | 'production' | undefined;

/**
 * Whether a database's `deletionProtection` asks for protection on this stage.
 *
 * `'production'` protects every stage except one known not to be production: the config's `stackConfig.stageType`,
 * then the type chosen when the stage was created in the Stacktape Console, then the stage name. A name that says
 * neither (`main`, `acme`) is protected. This decides a new database; whether an existing protection may be removed is
 * `mayRemoveDatabaseProtection`.
 */
export const resolveDatabaseDeletionProtection = ({
  deletionProtection,
  stageName,
  explicitStageType,
  consoleStageType
}: {
  deletionProtection: ProtectionSetting;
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

/**
 * Whether a template may drop the protection of a database that is protected now. `true`, `false` or no setting
 * behave as they always did. `'production'` removes protection only on an affirmative answer: `stackConfig.stageType`
 * or the type chosen in the Console says non-production now. A stage name alone, or a template restored by a rollback,
 * never removes it. A database the command knows nothing about (no config) keeps it.
 */
export const mayRemoveDatabaseProtection = ({
  deletionProtection,
  known,
  explicitStageType,
  consoleStageType
}: {
  deletionProtection: ProtectionSetting;
  /** Whether the command's config has this database. */
  known: boolean;
  explicitStageType?: StageType;
  consoleStageType?: StageType;
}): boolean => {
  if (!known) return false;
  if (deletionProtection !== 'production') return !deletionProtection;
  return (explicitStageType ?? consoleStageType) === 'non-production';
};
