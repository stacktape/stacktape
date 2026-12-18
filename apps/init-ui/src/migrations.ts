import { recommendedMigrationTiming, type MigrationRunner } from '@stacktape/config-inference/compose/first-deploy';

/** When a migration runs, as the configuration records it. */
export type MigrationTiming = 'release-command' | 'deploy-hook' | 'manual' | 'service-startup';

export type MigrationOption = {
  value: MigrationTiming;
  label: string;
  description: string;
  isRecommended: boolean;
  isDisabled: boolean;
};

const LABELS: Record<MigrationTiming, string> = {
  'release-command': 'Before each deploy goes live',
  'deploy-hook': 'Right after each deploy',
  manual: 'Run manually',
  'service-startup': 'When the app starts'
};

/** The choice as the options name it: a container service's deploy hook is its release command. */
export const chosenTiming = (chosen: string, runner: MigrationRunner): MigrationTiming =>
  chosen === 'release-command' || (chosen === 'deploy-hook' && runner === 'container')
    ? 'release-command'
    : chosen === 'deploy-hook' || chosen === 'service-startup'
      ? chosen
      : 'manual';

/**
 * Whether a hand-edited file does something else than the choice made in the wizard: it runs a migration nobody chose,
 * or no longer runs the one that was chosen. (One the app runs as it starts is the app's own, not the file's.)
 */
export const isMigrationSetByFile = ({
  chosen,
  runner,
  command,
  text
}: {
  chosen: string | undefined;
  runner: MigrationRunner;
  command: string;
  text: string;
}): boolean => {
  const timing = chosen === undefined ? 'manual' : chosenTiming(chosen, runner);
  return timing === 'service-startup' ? false : text.includes(command) === (timing === 'manual');
};

/** The decision's value for an option. */
export const timingToAnswer = (timing: MigrationTiming, runner: MigrationRunner): string =>
  timing === 'release-command' && runner === 'container' ? 'deploy-hook' : timing;

/**
 * When a service's migration can run, the same on Review and on Deploy: the wording, which one is recommended, and
 * which one waits for Docker.
 */
export const migrationOptions = ({
  runner,
  docker,
  chosen,
  isUpdate = false
}: {
  runner: MigrationRunner;
  /** Whether Docker answers on this machine; undefined while unknown. */
  docker: boolean | undefined;
  chosen: MigrationTiming | undefined;
  /** The stack already runs, so its database has tables. */
  isUpdate?: boolean;
}): MigrationOption[] => {
  const recommended = runner === 'container' ? 'release-command' : recommendedMigrationTiming(runner, docker);
  const option = (value: MigrationTiming, description: string, isDisabled = false): MigrationOption => ({
    value,
    label: LABELS[value],
    description,
    isRecommended: value === recommended,
    isDisabled
  });
  const withoutDocker = runner === 'site' && docker === false;
  return [
    ...(runner === 'after-deploy'
      ? []
      : [
          option(
            'release-command',
            withoutDocker
              ? "Docker isn't running on this computer. Start Docker to use this option."
              : `${runner === 'site' ? 'Docker builds an image on this computer to run it in AWS. ' : ''}If it fails, the deploy stops and the current version keeps serving.`,
            withoutDocker
          )
        ]),
    ...(runner === 'container'
      ? []
      : [
          option(
            'deploy-hook',
            runner === 'site'
              ? 'Stacktape runs it from this computer without Docker. The first requests can hit the old tables.'
              : 'Stacktape runs it from this computer. The first requests can hit the old tables.'
          )
        ]),
    ...(chosen === 'service-startup'
      ? [option('service-startup', 'Your app already runs migrations on startup.')]
      : []),
    option(
      'manual',
      isUpdate
        ? "New migrations won't apply until you run the command yourself."
        : 'Your app starts without its tables until you run the migration command.'
    )
  ];
};
