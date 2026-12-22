import { CopyButton, CopyIconButton } from '@stacktape/ui-react/copy-button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { LinkButton } from '@stacktape/ui-react/link-button';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { BiCheck, BiChevronRight, BiHide, BiShow } from 'react-icons/bi';
import {
  draftOf,
  generateSecretValue,
  isShownValue,
  isUnreachable,
  localValueReason,
  secretFailure,
  shortPath,
  valueSources,
  type LeftOutSecret,
  type SecretDraft,
  type SecretEntry
} from '../secrets-model';
import { FIELD } from '../steps/deploy/deploy-readiness';
import { Expand } from './Expand';
import { Field } from './Field';
import './secrets-list.css';

/** Rows that already have their value fold under one line from this many. */
const FOLD_FROM = 4;

/**
 * The values the app reads, as one list: the ones that need the customer first, then the ones that already have a
 * value (a random one, the project's `.env`, or the secret that is in AWS already), then the ones left out.
 *
 * Nothing leaves the page here. Deploy saves the values first. A secret that is in AWS keeps its value unless the
 * customer asks to replace it.
 */
export function SecretsList({
  open,
  filled,
  leftOut,
  inAws,
  replacing,
  drafts,
  savedHere,
  failures,
  readers,
  environmentFile,
  readCommand,
  isLocked,
  canLeaveOut,
  filename,
  showMissing,
  emptyText,
  pendingName,
  onDraft,
  onReplace,
  onLeaveOut
}: {
  /** The rows that started without a value, or with one for this machine. */
  open: readonly SecretEntry[];
  /** The rows that started with a value. */
  filled: readonly SecretEntry[];
  leftOut: readonly LeftOutSecret[];
  /** The secrets that exist in AWS, by name. */
  inAws: ReadonlySet<string>;
  /** The ones of those that get a new value. */
  replacing: ReadonlySet<string>;
  drafts: Readonly<Record<string, SecretDraft | undefined>>;
  /** What this page saved, for the values people read (a setting, a password). */
  savedHere: ReadonlyMap<string, string>;
  failures: Readonly<Record<string, string>>;
  /** The resource that reads each, where the page says it. */
  readers: ReadonlyMap<string, string>;
  environmentFile: string | undefined;
  /** Prints a saved value in a terminal. */
  readCommand: string;
  isLocked: boolean;
  /** False while the file is edited by hand: a variable is taken out there. */
  canLeaveOut: boolean;
  /** The config file's name, for saying where a skipped variable is missing. */
  filename: string;
  /** Deploy was pressed: the empty rows say they are needed. */
  showMissing: boolean;
  /** In an empty field, instead of what kind of value it takes. */
  emptyText?: string;
  /** The secret that is being left out or added back. */
  pendingName: string | undefined;
  onDraft: (name: string, draft: SecretDraft) => void;
  onReplace: (name: string, isReplacing: boolean) => void;
  onLeaveOut: (secret: LeftOutSecret, isOut: boolean) => void;
}) {
  const [showFilled, setShowFilled] = useState(false);
  const folds = open.length > 0 && filled.length >= FOLD_FROM;
  // A row that failed to save, or that Deploy is asking for, is never hidden.
  const mustShow =
    showFilled ||
    filled.some(
      (entry) =>
        failures[entry.name] !== undefined ||
        (showMissing && !inAws.has(entry.name) && (draftOf(drafts, entry.name)?.value ?? '').trim() === '')
    );
  // Skipping or adding one changes its row in place: it stays where it was, and the focus stays on it.
  const list = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState<readonly string[]>([]);
  const moved = useRef<{ name: string; isOut: boolean } | undefined>(undefined);
  const leaveOut = (secret: LeftOutSecret, isOut: boolean) => {
    setPinned([...(list.current?.querySelectorAll('[data-secret]') ?? [])].map((row) => row.id));
    moved.current = { name: secret.name, isOut };
    onLeaveOut(secret, isOut);
  };
  const isLeftOut = new Set(leftOut.map((secret) => secret.name));
  const leftOutKey = [...isLeftOut].join(',');
  useEffect(() => {
    if (moved.current === undefined || pendingName !== undefined) return;
    const { name, isOut } = moved.current;
    // The page hears of the new file a moment after the request is answered.
    if (leftOutKey.split(',').includes(name) === isOut) moved.current = undefined;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const row = document.getElementById(rowId(name));
    const control = row?.querySelector<HTMLElement>('input:not(:disabled)') ?? row?.querySelector('button');
    control?.focus({ preventScroll: true });
  }, [pendingName, leftOutKey]);
  const place = (name: string) => {
    const index = pinned.indexOf(rowId(name));
    return index === -1 ? pinned.length : index;
  };
  // A refused permission is one thing to say, not one per secret.
  const refused = [...open, ...filled].filter((entry) => secretFailure(failures[entry.name] ?? '').isPermission);
  const row = (entry: SecretEntry) => (
    <SecretRow
      canLeaveOut={canLeaveOut}
      draft={draftOf(drafts, entry.name)}
      emptyText={emptyText}
      entry={entry}
      environmentFile={environmentFile}
      failure={failures[entry.name]}
      isFailureSaid={refused.indexOf(entry) > 0}
      isInAws={inAws.has(entry.name)}
      isLocked={isLocked}
      isPending={pendingName === entry.name}
      isReplacing={replacing.has(entry.name)}
      key={entry.name}
      onDraft={(draft) => onDraft(entry.name, draft)}
      onLeaveOut={() => leaveOut({ name: entry.name, variable: entry.variable }, true)}
      onReplace={(isReplacing) => onReplace(entry.name, isReplacing)}
      readCommand={readCommand}
      reader={readers.get(entry.name)}
      savedHere={savedHere.get(entry.name)}
      showMissing={showMissing}
    />
  );
  const leftOutRow = (secret: LeftOutSecret) => (
    <li className="w-secret is-left-out" data-secret id={rowId(secret.name)} key={secret.name}>
      <div className="w-secret-label">
        <span className="w-secret-name">{secret.variable}</span>
      </div>
      <p className="w-secret-out">
        {canLeaveOut
          ? (secret.reason ?? `This value is skipped and won't be in ${filename}.`)
          : `Your edited ${filename} doesn't include this.`}
      </p>
      {canLeaveOut && (
        <LinkButton
          aria-label={`Add ${secret.variable}`}
          className="w-secret-action"
          disabled={isLocked || pendingName === secret.name}
          onClick={() => leaveOut(secret, false)}
          tone="muted"
        >
          Add
        </LinkButton>
      )}
    </li>
  );
  const shown = [...open, ...(folds ? [] : filled)]
    .filter((entry) => !isLeftOut.has(entry.name))
    .map((entry) => ({ name: entry.name, element: row(entry) }));
  const rows = [...shown, ...leftOut.map((secret) => ({ name: secret.name, element: leftOutRow(secret) }))].toSorted(
    (one, other) => place(one.name) - place(other.name)
  );
  return (
    <div className="w-secrets" ref={list}>
      <ul className="w-secret-list">{rows.map(({ element }) => element)}</ul>
      {folds && (
        <div className="w-fold">
          <button
            aria-controls="secrets-filled"
            aria-expanded={mustShow}
            className="w-disclosure"
            onClick={() => setShowFilled(!showFilled)}
            type="button"
          >
            <BiChevronRight aria-hidden className="w-chevron" size={16} />
            {filled.length} more already set ({valueSources(filled, drafts, inAws, environmentFile)})
          </button>
          <Expand id="secrets-filled" isOpen={mustShow}>
            <ul className="w-secret-list w-secret-more">{filled.map(row)}</ul>
          </Expand>
        </div>
      )}
      {refused[0] !== undefined && <PermissionRequest detail={failures[refused[0].name] ?? ''} />}
    </div>
  );
}

const rowId = (name: string) => `secret-${name}`;

/** Enter in a value's field goes to the next empty one. */
const focusNextEmpty = (event: KeyboardEvent<HTMLInputElement>) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const list = event.currentTarget.closest('.w-secrets');
  const fields = [...(list?.querySelectorAll<HTMLInputElement>('input:not(:disabled)') ?? [])];
  const after = fields.slice(fields.indexOf(event.currentTarget) + 1);
  const next = after.find((field) => field.value.trim() === '');
  next?.focus();
};

function SecretRow({
  entry,
  draft,
  emptyText,
  isInAws,
  isReplacing,
  savedHere,
  failure,
  isFailureSaid,
  readCommand,
  reader,
  environmentFile,
  isLocked,
  canLeaveOut,
  isPending,
  showMissing,
  onDraft,
  onReplace,
  onLeaveOut
}: {
  entry: SecretEntry;
  draft: SecretDraft | undefined;
  emptyText: string | undefined;
  isInAws: boolean;
  isReplacing: boolean;
  savedHere: string | undefined;
  failure: string | undefined;
  /** Another row says why already. */
  isFailureSaid: boolean;
  readCommand: string;
  reader: string | undefined;
  environmentFile: string | undefined;
  isLocked: boolean;
  canLeaveOut: boolean;
  isPending: boolean;
  showMissing: boolean;
  onDraft: (draft: SecretDraft) => void;
  onReplace: (isReplacing: boolean) => void;
  onLeaveOut: () => void;
}) {
  const [isRevealed, setRevealed] = useState(false);
  const value = draft?.value ?? '';
  const isEmpty = value.trim() === '';
  const isShown = isShownValue(entry);
  const isKept = isInAws && !isReplacing;
  const local = isEmpty || draft?.origin === 'random' ? undefined : localValueReason(value);
  const problem =
    failure !== undefined && !isKept
      ? isFailureSaid
        ? 'Not saved'
        : secretFailure(failure).text
      : isUnreachable(entry, value)
        ? "AWS can't reach this local address. Enter a remote address."
        : showMissing && isEmpty && !isKept
          ? isReplacing
            ? 'Enter a new value, or cancel to keep the value in AWS.'
            : 'Enter a value, or skip it if your app can run without it.'
          : undefined;
  const warning =
    local === undefined
      ? undefined
      : local === 'local'
        ? 'This looks like a local development value. Change it if the deployed app needs another.'
        : 'This looks like an example value.';
  const source = entry.source === undefined ? undefined : shortPath(entry.source.file, entry.source.line);
  const origin =
    isKept || isEmpty
      ? undefined
      : draft?.origin === 'random'
        ? 'Generated for you'
        : draft?.origin === 'env'
          ? `From ${environmentFile ?? '.env'}`
          : undefined;
  const where: ReactNode[] = [
    ...(reader === undefined ? [] : [`Read by ${reader}`]),
    ...(entry.note === undefined ? [] : [entry.note]),
    ...(entry.note !== undefined || source === undefined
      ? []
      : [
          <span className="w-secret-path" key="source" title={`${entry.source!.file}:${entry.source!.line}`}>
            {source}
          </span>
        ]),
    ...(origin === undefined ? [] : [origin])
  ];
  const canFill = entry.canGenerate && !isKept && draft?.origin !== 'random' && !isLocked;

  return (
    <li
      className={`w-secret${problem === undefined ? '' : ' is-wrong'}${isKept ? ' is-kept' : ''}`}
      data-secret
      id={rowId(entry.name)}
    >
      <div className="w-secret-label">
        <span className="w-secret-name">{entry.variable}</span>
        {(where.length > 0 || canFill) && (
          <span className="w-secret-source">
            {where.map((part, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- parts of one fixed line.
              <span key={index}>
                {index > 0 && ' · '}
                {part}
              </span>
            ))}
            {canFill && (
              <button
                className="w-link w-secret-random"
                onClick={() => onDraft({ value: generateSecretValue(entry.variable), origin: 'random' })}
                type="button"
              >
                Use a random value
              </button>
            )}
          </span>
        )}
      </div>

      {isKept ? (
        <div className="w-secret-saved">
          <span className="w-saved">
            <BiCheck aria-hidden size={16} /> Saved in AWS
          </span>
          {isShown && savedHere !== undefined && <span className="w-secret-value">{savedHere}</span>}
          {isShown && savedHere === undefined && entry.kind === 'secret' && (
            <span className="w-secret-kept">
              Run <span className="w-code">{readCommand}</span> to print it.
            </span>
          )}
          {failure !== undefined && <span className="w-secret-kept">{failure}</span>}
        </div>
      ) : (
        <div className="w-secret-form">
          <Field
            aria-label={`Value for ${entry.variable}`}
            disabled={isLocked}
            id={FIELD.secret(entry.name)}
            onChange={(event) => onDraft({ value: event.target.value, origin: 'typed' })}
            onKeyDown={focusNextEmpty}
            placeholder={
              emptyText ??
              (entry.kind === 'outside'
                ? /ur[li]$/i.test(entry.variable)
                  ? 'Service URL'
                  : 'host.example.com'
                : entry.kind === 'setting'
                  ? 'Value'
                  : 'Secret value')
            }
            reserveMessageSpace={false}
            trailing={
              isEmpty ? undefined : isShown ? (
                draft?.origin === 'random' ? (
                  <CopyIconButton label={`Copy ${entry.variable}`} size={26} value={value} />
                ) : undefined
              ) : (
                <button
                  aria-label={isRevealed ? `Hide ${entry.variable}` : `Show ${entry.variable}`}
                  className="w-secret-eye"
                  onClick={() => setRevealed(!isRevealed)}
                  type="button"
                >
                  {isRevealed ? <BiHide aria-hidden size={16} /> : <BiShow aria-hidden size={16} />}
                </button>
              )
            }
            isConcealed={!isShown && !isRevealed}
            value={value}
            {...(problem !== undefined
              ? { message: problem, messageTone: 'error' as const }
              : warning !== undefined
                ? { message: warning }
                : isReplacing
                  ? { message: 'Every app that reads this secret will get the new value.' }
                  : {})}
          />
        </div>
      )}

      <div className="w-secret-actions">
        {isInAws && (
          <LinkButton
            aria-label={isReplacing ? `Keep ${entry.variable} unchanged in AWS` : `Replace ${entry.variable}`}
            className="w-secret-action"
            disabled={isLocked}
            onClick={() => {
              onReplace(!isReplacing);
              // The field it opens is what comes next.
              if (!isReplacing) setTimeout(() => document.getElementById(FIELD.secret(entry.name))?.focus(), 0);
            }}
            tone="muted"
          >
            {isReplacing ? 'Cancel' : 'Replace'}
          </LinkButton>
        )}
        {canLeaveOut &&
          !isReplacing &&
          (isPending ? (
            <span className="w-secret-action">
              <Spinner />
            </span>
          ) : (
            <LinkButton
              aria-label={`Skip ${entry.variable}`}
              className="w-secret-action"
              data-testid="secret-dismiss"
              disabled={isLocked}
              onClick={onLeaveOut}
              tone="muted"
            >
              Skip
            </LinkButton>
          ))}
      </div>
    </li>
  );
}

/** What to ask the person who manages the AWS account for, after it refused to save a secret. */
function PermissionRequest({ detail }: { detail: string }) {
  const login = /User: (arn:\S+)/.exec(detail)?.[1];
  const request = `Please give ${login ?? 'my AWS login'} secretsmanager:CreateSecret, secretsmanager:PutSecretValue, and secretsmanager:ListSecrets so I can deploy with Stacktape.`;
  return (
    <div className="w-secret-request">
      <p className="w-check-meta">
        Pick another AWS profile above, or send this message to whoever manages your AWS account:
      </p>
      <p className="w-secret-request-text">{request}</p>
      <div>
        <CopyButton label="Copy message" value={request} />
      </div>
    </div>
  );
}
