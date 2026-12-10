import type { MigrationRunner } from '@stacktape/config-inference/compose/first-deploy';
import { Badge } from '@stacktape/ui-react/badge';
import { Button } from '@stacktape/ui-react/button';
import { CommandLine } from '@stacktape/ui-react/command-line';
import { Spinner } from '@stacktape/ui-react/spinner';
import { useState } from 'react';
import { ChoiceCard } from '../../components/ChoiceCard';
import { InfoTip } from '../../components/InfoTip';
import { chosenTiming, migrationOptions, timingToAnswer, type MigrationTiming } from '../../migrations';
import type { WizardState } from '../../session';
import { FIELD } from './deploy-readiness';
import { Section } from './Section';

export type Migration = { command: string; decisionId: string; chosen: string | undefined; runner: MigrationRunner };

const TITLE = (
  <>
    Database migrations
    <InfoTip about="database migrations">
      Choose when to run your migration command so the database schema matches your app.
    </InfoTip>
  </>
);

/**
 * When the database gets its tables. The wizard has already picked the option it recommends, so this is one line and a
 * "Change"; opened, one question with one line per answer.
 *
 * A hand-edited file that says something else than the choice decides, and the row says what it does. It never holds
 * the deploy then.
 */
export function MigrationSection({
  migration,
  docker,
  edited,
  isUpdate,
  isLocked,
  busy,
  failure,
  isOpen,
  onToggle,
  onDecision,
  onEditFile,
  onRecheck
}: {
  migration: Migration;
  /** Whether Docker answers on this machine; undefined while unknown. */
  docker: boolean | undefined;
  /** The file as edited by hand, when it says something else than the choice made here. */
  edited: { filename: string; text: string } | undefined;
  isUpdate: boolean;
  isLocked: boolean;
  busy: string | undefined;
  /** Why the last choice could not be applied. */
  failure: string | undefined;
  isOpen: boolean;
  onToggle: () => void;
  onDecision: (id: string, value: string) => void;
  onEditFile: () => void;
  onRecheck: () => void;
}) {
  const [picked, setPicked] = useState<MigrationTiming | undefined>();
  /** The choice pressed last: if it could not be applied, its own card says why. */
  const [pressed, setPressed] = useState<MigrationTiming | undefined>();
  const isApplying = busy === migration.decisionId;
  // The choice shows as chosen from the click on; the configuration's own answer takes over once it is applied.
  if (picked !== undefined && !isApplying && busy === undefined) setPicked(undefined);
  const command = <span className="w-code">{migration.command}</span>;

  if (edited !== undefined) {
    return (
      <Section
        id="migrations"
        isOpen={false}
        label="database migrations"
        state="ready"
        summary={
          <p className="w-check-meta">
            {edited.text.includes(migration.command) ? (
              <>
                <span className="w-code">{edited.filename}</span> runs {command}.
              </>
            ) : (
              <>
                <span className="w-code">{edited.filename}</span> does not run {command}, so you run it yourself.
              </>
            )}{' '}
            <button className="w-link" onClick={onEditFile} type="button">
              Edit the file
            </button>
          </p>
        }
        title={TITLE}
      />
    );
  }

  const settled = migration.chosen === undefined ? undefined : chosenTiming(migration.chosen, migration.runner);
  const shown = picked ?? settled;
  const failureLine = (
    <p className="w-error-text" role="alert">
      {failure}
    </p>
  );
  const options = migrationOptions({ runner: migration.runner, docker, chosen: settled, isUpdate });
  return (
    <Section
      id="migrations"
      isOpen={isOpen}
      label="database migrations"
      onToggle={onToggle}
      state={settled === undefined ? 'todo' : 'ready'}
      summary={
        <p className="w-check-meta">
          {settled === undefined ? (
            <>Choose when {command} runs.</>
          ) : settled === 'manual' ? (
            <>You run {command} yourself.</>
          ) : (
            <>
              {command} runs{' '}
              {settled === 'release-command'
                ? 'before each deploy goes live'
                : settled === 'deploy-hook'
                  ? 'from this machine, right after each deploy'
                  : 'when the app starts'}
              .
            </>
          )}
        </p>
      }
      title={TITLE}
    >
      <fieldset className="w-choice-cards" id={FIELD.migration}>
        <legend>When should {command} run?</legend>
        {options.map((option) => (
          <ChoiceCard
            aside={isApplying && picked === option.value ? <Spinner /> : undefined}
            description={option.description}
            footer={
              option.isDisabled ? (
                <Button isLoading={busy === 'recheck'} onClick={onRecheck} variant="secondary">
                  Check for Docker again
                </Button>
              ) : failure !== undefined && pressed === option.value ? (
                failureLine
              ) : undefined
            }
            isChecked={shown === option.value}
            isDisabled={isLocked || option.isDisabled || (isApplying && picked !== option.value)}
            key={option.value}
            label={
              <>
                {option.label}
                {option.isRecommended && (
                  <Badge size="small" tone="brand">
                    Recommended
                  </Badge>
                )}
              </>
            }
            name="migration-timing"
            onSelect={() => {
              setPicked(option.value);
              setPressed(option.value);
              onDecision(migration.decisionId, timingToAnswer(option.value, migration.runner));
            }}
            value={option.value}
          >
            {option.value === 'manual' ? (
              <CommandLine command={migration.command} fill label="Copy the migration command" />
            ) : undefined}
          </ChoiceCard>
        ))}
      </fieldset>
      {failure !== undefined && pressed === undefined && failureLine}
    </Section>
  );
}

/** "app uses Drizzle Kit, but nothing in your project runs "npx drizzle-kit migrate". …" → the service and command. */
export const runnableMigration = (gap: {
  subject: string;
  message: string;
}): { service: string; command: string } | undefined => {
  const service = /^(.+)\.migrations$/.exec(gap.subject)?.[1];
  const command = /uses .+, but nothing in your project runs "([^"]+)"/.exec(gap.message)?.[1];
  return service === undefined || command === undefined ? undefined : { service, command };
};

export type MigrationDecision = NonNullable<WizardState['facts']>['decisions'][number];
