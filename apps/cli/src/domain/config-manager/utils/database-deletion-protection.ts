import { inferStageNameKind, type StageType } from '@stacktape/console-api/stages';

export type DatabaseDeletionProtection = {
  enabled: boolean;
  /**
   * `kept`: only the stage name says the stage is not production, and the deployed database is protected, so the
   * protection stays on. A name is enough to leave a new database unprotected, not to remove protection.
   */
  reason?: 'kept';
};

/**
 * Whether a database's `deletionProtection` protects it on this stage.
 *
 * `'production'` protects every stage except one known not to be production, and it turns protection off only on an
 * affirmative answer: the config's `stackConfig.stageType`, then the type chosen when the stage was created in the
 * Stacktape Console. Without either, a stage name that says non-production (`dev`, `pr-12`) leaves a new database
 * unprotected but keeps the protection of one that is deployed with it: a deploy that cannot see the Console's type
 * (local credentials, no Stacktape account) must not remove protection the Console's type put there. A name that says
 * neither (`main`, `acme`) is protected.
 */
export const resolveDatabaseDeletionProtection = ({
  deletionProtection,
  stageName,
  explicitStageType,
  consoleStageType,
  deployedWithProtection
}: {
  deletionProtection: boolean | 'production' | undefined;
  stageName: string;
  explicitStageType?: StageType;
  consoleStageType?: StageType;
  /** Whether the deployed stack protects this database now; undefined when the stack is not known (yet). */
  deployedWithProtection?: boolean;
}): DatabaseDeletionProtection => {
  if (deletionProtection !== 'production') return { enabled: !!deletionProtection };
  const affirmative = explicitStageType ?? consoleStageType;
  if (affirmative) return { enabled: affirmative === 'production' };
  if (inferStageNameKind(stageName) !== 'non-production') return { enabled: true };
  return deployedWithProtection ? { enabled: true, reason: 'kept' } : { enabled: false };
};
