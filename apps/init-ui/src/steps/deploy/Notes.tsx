import { CommandLine } from '@stacktape/ui-react/command-line';
import { Fragment, useState, type ReactNode } from 'react';
import { BiChevronRight } from 'react-icons/bi';
import { Expand } from '../../components/Expand';
import { notesHeading, type PlainNote } from '../../gaps';

/** Text from the analysis with its backticked names set as code. */
export const withCode = (text: string): ReactNode =>
  text.split(/`([^`]+)`/).map((part, index) =>
    index % 2 ? (
      // oxlint-disable-next-line react/no-array-index-key -- positions in a fixed string.
      <span className="w-code" key={index}>
        {part}
      </span>
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- positions in a fixed string.
      <Fragment key={index}>{part}</Fragment>
    )
  );

/**
 * What the analysis noticed that the page does not ask about: the last row of the card ("3 notes about compose.yml").
 * Opened, each note says what it means for the deploy, then what to do about it.
 */
export function Notes({ notes }: { notes: readonly PlainNote[] }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <li className="w-check w-deploy-notes" id="deploy-notes-row">
      <button
        aria-controls="deploy-notes"
        aria-expanded={isOpen}
        className="w-disclosure"
        onClick={() => setOpen(!isOpen)}
        type="button"
      >
        <BiChevronRight aria-hidden className="w-chevron" size={16} />
        {notesHeading(notes)}
      </button>
      <Expand id="deploy-notes" isOpen={isOpen}>
        <ul className="w-notes-list">
          {notes.map((note) => (
            <li key={note.key}>
              <p className="w-note-title">{withCode(note.title)}</p>
              {note.body !== '' && <p className="w-note-body">{withCode(note.body)}</p>}
            </li>
          ))}
        </ul>
      </Expand>
    </li>
  );
}

/**
 * A migration the deploy cannot run for the customer (SQLite, reachable only from inside the running app): what
 * happens without it, then the command and where it goes. Any other wording is shown whole.
 */
export function MigrationNote({ message }: { message: string }) {
  const known =
    /^Stacktape can't run SQLite migrations for (\S+) during the deploy .+ Run "([^"]+)" before starting the server/.exec(
      message
    );
  if (known === null) return <p className="w-check-meta">{withCode(message.replace(/"([^"]+)"/g, '`$1`'))}</p>;
  const [, service, command] = known;
  return (
    <>
      <p className="w-check-meta">
        Only the running app can reach its SQLite file, so migrations can't run during deploy. Until{' '}
        <span className="w-code">{service}</span> runs this before it starts its server, the app has no tables:
      </p>
      <CommandLine command={command ?? ''} fill label="Copy the migration command" />
    </>
  );
}
