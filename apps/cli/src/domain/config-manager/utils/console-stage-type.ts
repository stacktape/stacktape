import { parseStageType } from '@stacktape/console-api/stages';

type StageTypes = Record<string, string> | null;
export type ProjectWithStageTypes = { name: string; consoleStageTypes?: StageTypes; deployedStageTypes?: StageTypes };
type ProjectStage = {
  projects: ProjectWithStageTypes[] | undefined;
  projectName: string;
  stage: string;
};

/**
 * Own properties only: a stage named `constructor` must not read a function from the object's prototype, and anything
 * but a stage type counts as none.
 */
const stageTypeIn = (
  kind: 'consoleStageTypes' | 'deployedStageTypes',
  { projects, projectName, stage }: ProjectStage
) => {
  const types = projects?.find(({ name }) => name === projectName)?.[kind];
  return types && Object.hasOwn(types, stage) ? (parseStageType(types[stage]) ?? undefined) : undefined;
};

/** The type chosen when the stage was created in the Stacktape Console. */
export const consoleStageTypeOf = (stage: ProjectStage) => stageTypeIn('consoleStageTypes', stage);

/** The type the config of the stage's last successful deploy declared. */
export const deployedStageTypeOf = (stage: ProjectStage) => stageTypeIn('deployedStageTypes', stage);
