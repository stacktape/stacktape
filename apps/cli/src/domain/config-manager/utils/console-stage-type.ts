import { parseStageType } from '@stacktape/console-api/stages';

/**
 * The type chosen when the stage was created in the Stacktape Console. Own properties only: a stage named `constructor`
 * must not read a function from the object's prototype, and anything but a stage type counts as none.
 */
export const consoleStageTypeOf = ({
  projects,
  projectName,
  stage
}: {
  projects: { name: string; consoleStageTypes?: Record<string, string> | null }[] | undefined;
  projectName: string;
  stage: string;
}) => {
  const types = projects?.find(({ name }) => name === projectName)?.consoleStageTypes;
  return types && Object.hasOwn(types, stage) ? (parseStageType(types[stage]) ?? undefined) : undefined;
};
