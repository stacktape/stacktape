import { describe, expect, it } from 'bun:test';
import { chosenTiming, isMigrationSetByFile, migrationOptions, timingToAnswer } from './migrations';

const shown = (options: ReturnType<typeof migrationOptions>) =>
  options.map((option) => `${option.value}${option.isRecommended ? '*' : ''}${option.isDisabled ? ' (off)' : ''}`);

const manual = (isUpdate: boolean) =>
  migrationOptions({ runner: 'container', docker: true, chosen: undefined, isUpdate }).find(
    (option) => option.value === 'manual'
  )?.description;

describe('when migrations can run', () => {
  it('a container runs them before each deploy, under one name', () => {
    expect(shown(migrationOptions({ runner: 'container', docker: undefined, chosen: 'release-command' }))).toEqual([
      'release-command*',
      'manual'
    ]);
    // The decision calls a container's release command a deploy hook.
    expect(chosenTiming('deploy-hook', 'container')).toBe('release-command');
    expect(timingToAnswer('release-command', 'container')).toBe('deploy-hook');
  });

  it('a site needs Docker to run them before, and runs them after without it', () => {
    expect(shown(migrationOptions({ runner: 'site', docker: true, chosen: undefined }))).toEqual([
      'release-command*',
      'deploy-hook',
      'manual'
    ]);
    expect(shown(migrationOptions({ runner: 'site', docker: false, chosen: undefined }))).toEqual([
      'release-command (off)',
      'deploy-hook*',
      'manual'
    ]);
    expect(timingToAnswer('release-command', 'site')).toBe('release-command');
  });

  it('an app that already runs them at startup keeps that answer', () => {
    expect(shown(migrationOptions({ runner: 'container', docker: true, chosen: 'service-startup' }))).toContain(
      'service-startup'
    );
  });

  it('does not say an app that already runs has no tables', () => {
    expect(manual(false)).toContain('without its tables');
    expect(manual(true)).not.toContain('without its tables');
  });

  it('knows when a hand-edited file does something else than the choice', () => {
    const command = 'npx prisma migrate deploy';
    const isSetByFile = (chosen: string | undefined, text: string) =>
      isMigrationSetByFile({ chosen, runner: 'container', command, text });
    const runs = `releaseCommand: ${command}`;
    // An edit that has nothing to do with migrations leaves the choice where it was.
    expect(isSetByFile(undefined, 'resources: {}')).toBe(false);
    expect(isSetByFile('deploy-hook', runs)).toBe(false);
    expect(isSetByFile('manual', 'resources: {}')).toBe(false);
    expect(isSetByFile('service-startup', 'resources: {}')).toBe(false);
    // The user wrote it into the file, or took it out.
    expect(isSetByFile(undefined, runs)).toBe(true);
    expect(isSetByFile('deploy-hook', 'resources: {}')).toBe(true);
  });
});
