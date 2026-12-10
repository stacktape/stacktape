import { CopyButton, CopyIconButton } from '@stacktape/ui-react/copy-button';
import { Spinner } from '@stacktape/ui-react/spinner';
import { TextField } from '@stacktape/ui-react/text-field';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { BiCheck, BiChevronRight, BiHide, BiShow } from 'react-icons/bi';
import {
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
  isLocked,
  canLeaveOut,
  filename,
  showMissing,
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
  /** The resource that reads each, when more than one does. */
  readers: ReadonlyMap<string, string>;
  environmentFile: string | undefined;
  isLocked: boolean;
  /** False while the file is edited by hand: a variable is taken out there. */
  canLeaveOut: boolean;
  /** The config file's name, for saying where a skipped variable is missing. */
  filename: string;
  /** Deploy was pressed: the empty rows say they are needed. */
  showMissing: boolean;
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
        (showMissing && !inAws.has(entry.name) && (drafts[entry.name]?.value ?? '').trim() === '')
    );
  const row = (entry: SecretEntry) => (
    <SecretRow
      canLeaveOut={canLeaveOut}
      draft={drafts[entry.name]}
      entry={entry}
      environmentFile={environmentFile}
      failure={failures[entry.name]}
      isInAws={inAws.has(entry.name)}
      isLocked={isLocked}
      isPending={pendingName === entry.name}
      isReplacing={replacing.has(entry.name)}
      key={entry.name}
      onDraft={(draft) => onDraft(entry.name, draft)}
      onLeaveOut={() => onLeaveOut({ name: entry.name, variable: entry.variable }, true)}
      onReplace={(isReplacing) => onReplace(entry.name, isReplacing)}
      reader={readers.get(entry.name)}
      savedHere={savedHere.get(entry.name)}
      showMissing={showMissing}
    />
  );
  return (
    <div className="w-secrets">
      <ul className="w-secret-list">
        {open.map(row)}
        {!folds && filled.map(row)}
        {leftOut.map((secret) => (
          <li className="w-secret is-left-out" key={secret.name}>
            <div className="w-secret-label">
              <span className="w-secret-name">{secret.variable}</span>
            </div>
            <p className="w-secret-out">
              {secret.reason ?? `Skipped. Not in ${filename}${canLeaveOut ? '; use Add to include it' : ''}.`}
            </p>
            {canLeaveOut && (
              <button
                aria-label={`Add ${secret.variable}`}
                className="w-link w-small w-secret-action"
                disabled={isLocked || pendingName === secret.name}
                onClick={() => onLeaveOut(secret, false)}
                type="button"
              >
                Add
              </button>
            )}
          </li>
        ))}
      </ul>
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
            {filled.length} more with a value: {valueSources(filled, drafts, inAws, environmentFile)}
          </button>
          <Expand id="secrets-filled" isOpen={mustShow}>
            <ul className="w-secret-list w-secret-more">{filled.map(row)}</ul>
          </Expand>
        </div>
      )}
      {Object.values(failures).some((detail) => secretFailure(detail).isPermission) && (
        <PermissionRequest detail={Object.values(failures).find((detail) => secretFailure(detail).isPermission)!} />
      )}
    </div>
  );
}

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
  isInAws,
  isReplacing,
  savedHere,
  failure,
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
  isInAws: boolean;
  isReplacing: boolean;
  savedHere: string | undefined;
  failure: string | undefined;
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
      ? secretFailure(failure).text
      : isUnreachable(entry, value)
        ? "AWS can't reach this local address. Enter a remote address."
        : showMissing && isEmpty && !isKept
          ? isReplacing
            ? 'Enter a new value, or cancel to keep the one in AWS.'
            : 'Enter a value, or skip it if the app runs without it.'
          : undefined;
  const warning =
    local === undefined
      ? undefined
      : local === 'local'
        ? 'Points to your machine. Change it if the deployed app needs another value.'
        : 'This looks like an example value.';
  const source = entry.source === undefined ? undefined : shortPath(entry.source.file, entry.source.line);
  const origin =
    isKept || isEmpty
      ? undefined
      : draft?.origin === 'random'
        ? 'Random value'
        : draft?.origin === 'env'
          ? `From ${environmentFile ?? '.env'}`
          : undefined;
  const where: ReactNode[] = [
    ...(reader === undefined ? [] : [`read by ${reader}`]),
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
    <li className={`w-secret${problem === undefined ? '' : ' is-wrong'}`} id={`secret-${entry.name}`}>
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
            <BiCheck aria-hidden size={16} /> In AWS
          </span>
          {isShown && savedHere !== undefined && <span className="w-secret-value">{savedHere}</span>}
          {failure !== undefined && <span className="w-secret-kept">{failure}</span>}
        </div>
      ) : (
        <div className="w-secret-form">
          <TextField
            aria-label={`Value for ${entry.variable}`}
            autoComplete="off"
            disabled={isLocked}
            id={FIELD.secret(entry.name)}
            onChange={(event) => onDraft({ value: event.target.value, origin: 'typed' })}
            onKeyDown={focusNextEmpty}
            placeholder={
              entry.kind === 'outside' ? 'https://example.com' : entry.kind === 'setting' ? 'Value' : 'Secret value'
            }
            reserveMessageSpace={false}
            spellCheck={false}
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
            type={isShown || isRevealed ? 'text' : 'password'}
            value={value}
            {...(problem !== undefined
              ? { message: problem, messageTone: 'error' as const }
              : warning !== undefined
                ? { message: warning }
                : isReplacing
                  ? { message: 'Every app that reads this secret gets the new value.' }
                  : {})}
          />
        </div>
      )}

      {isInAws ? (
        <button
          aria-label={isReplacing ? `Keep ${entry.variable} as it is in AWS` : `Replace ${entry.variable}`}
          className="w-link w-small w-secret-action"
          disabled={isLocked}
          onClick={() => {
            onReplace(!isReplacing);
            // The field it opens is what comes next.
            if (!isReplacing) setTimeout(() => document.getElementById(FIELD.secret(entry.name))?.focus(), 0);
          }}
          type="button"
        >
          {isReplacing ? 'Cancel' : 'Replace'}
        </button>
      ) : canLeaveOut ? (
        isPending ? (
          <span className="w-secret-action">
            <Spinner />
          </span>
        ) : (
          <button
            aria-label={`Skip ${entry.variable}`}
            className="w-link w-small w-secret-action"
            data-testid="secret-dismiss"
            disabled={isLocked}
            onClick={onLeaveOut}
            type="button"
          >
            Skip
          </button>
        )
      ) : null}
    </li>
  );
}

/** What to ask the person who manages the AWS account for, after it refused to save a secret. */
function PermissionRequest({ detail }: { detail: string }) {
  const login = /User: (arn:\S+)/.exec(detail)?.[1];
  const request = `Please allow ${login ?? 'my AWS login'} to use secretsmanager:CreateSecret, secretsmanager:PutSecretValue and secretsmanager:ListSecrets. I need them to deploy with Stacktape.`;
  return (
    <div className="w-secret-request">
      <p className="w-check-meta">Use another AWS profile above, or send this to whoever manages the AWS account:</p>
      <p className="w-secret-request-text">{request}</p>
      <div>
        <CopyButton label="Copy the request" value={request} />
      </div>
    </div>
  );
}
