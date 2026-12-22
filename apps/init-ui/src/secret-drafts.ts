import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import {
  draftOf,
  initialDraft,
  startsOpen,
  type EnvironmentValues,
  type SecretDraft,
  type SecretEntry
} from './secrets-model';

export type SecretDrafts = Readonly<Record<string, SecretDraft | undefined>>;

/** The project's `.env` values for the secrets, as the CLI answers with them. */
export type LoadEnvironment = () => Promise<
  { file: string; values: Array<{ name: string; value: string }> } | { file: undefined }
>;

/**
 * What was typed or filled in for each secret, for as long as the page is open: the same values on Review and on
 * Deploy, and a look at one and back loses nothing. Only in this page's memory, per project: never in the session
 * state, the browser's storage, the file or the telemetry. The values leave the page when Deploy saves them in AWS.
 */
const kept: { project: string | undefined; drafts: SecretDrafts } = { project: undefined, drafts: {} };

/**
 * The secrets' values and where they start: a random one for a secret only the app uses, the project's `.env` value
 * for the rest. Filled once per secret, so what the person typed is never replaced. A value from `.env` follows the file
 * instead: it is read again on each screen, and a value taken out of it is not saved from here.
 */
export const useSecretDrafts = ({
  project,
  entries,
  inAws,
  canSave,
  isLookingUp,
  onLoadEnvironment
}: {
  project: string;
  entries: readonly SecretEntry[];
  /** The ones AWS has already: they keep their value there and start with none here. */
  inAws: ReadonlySet<string>;
  /** Values can be saved from this page. Without that there is nothing to fill in. */
  canSave: boolean;
  /** The CLI is still asking AWS which ones exist. */
  isLookingUp: boolean;
  onLoadEnvironment: LoadEnvironment;
}): {
  drafts: SecretDrafts;
  setDrafts: Dispatch<SetStateAction<SecretDrafts>>;
  /** The project's file the `.env` values came from. */
  environmentFile: string | undefined;
  isEnvironmentRead: boolean;
  /** The `.env` values and the secrets in AWS have been looked at, so every row has its start. */
  isSettled: boolean;
  /** The rows that started without a value, or with one for this machine. */
  open: SecretEntry[];
  /** The rows that started with a value. */
  filled: SecretEntry[];
} => {
  const [drafts, setDrafts] = useState<SecretDrafts>(() => (kept.project === project ? kept.drafts : {}));
  useEffect(() => {
    kept.project = project;
    kept.drafts = drafts;
  }, [project, drafts]);

  // What the project's `.env` sets for these, read once they can be saved from here and again if the variables change
  // (a hand edit).
  const [environment, setEnvironment] = useState<EnvironmentValues | undefined>();
  const [isEnvironmentRead, setEnvironmentRead] = useState(false);
  const variablesKey = entries.map((entry) => entry.variable).join(',');
  useEffect(() => {
    if (!canSave || variablesKey === '') return;
    let current = true;
    void (async () => {
      const read = await onLoadEnvironment().catch(() => ({ file: undefined }));
      if (!current) return;
      setEnvironment(
        read.file === undefined
          ? undefined
          : { file: read.file, values: new Map(read.values.map((entry) => [entry.name, entry.value])) }
      );
      setEnvironmentRead(true);
    })();
    return () => {
      current = false;
    };
  }, [canSave, variablesKey, onLoadEnvironment]);

  // Which rows lead the list is settled when they get their start: a row does not move while it is being filled in.
  const [order, setOrder] = useState<Readonly<Record<string, 'open' | 'filled'>>>({});
  const unsaved = entries.filter((entry) => !inAws.has(entry.name));
  const isSettled = isEnvironmentRead && !isLookingUp;
  const rowsKey = `${entries.map((entry) => entry.name).join(',')}|${unsaved.length}|${environment?.file ?? ''}|${isSettled}`;
  // Each row gets its start when what the rows hold changes (`rowsKey`), as the page renders it.
  const startsFor = { canSave, isEnvironmentRead, environment, rowsKey };
  const [startedFor, setStartedFor] = useState<typeof startsFor | undefined>();
  if (
    startedFor?.canSave !== canSave ||
    startedFor.isEnvironmentRead !== isEnvironmentRead ||
    startedFor.environment !== environment ||
    startedFor.rowsKey !== rowsKey
  ) {
    setStartedFor(startsFor);
    if (canSave && isEnvironmentRead) {
      const started = startedDrafts(unsaved, drafts, environment);
      setDrafts((current) => ({ ...started, ...withoutEnvironment(current) }));
      if (isSettled) setOrder((current) => rowOrder(current, entries, inAws, started));
    }
  }

  return {
    drafts,
    setDrafts,
    environmentFile: environment?.file,
    isEnvironmentRead,
    isSettled,
    open: entries.filter((entry) => order[entry.name] !== 'filled'),
    filled: entries.filter((entry) => order[entry.name] === 'filled')
  };
};

/** The start of each row not in AWS: what it holds already, else a random value or the `.env` one. */
const startedDrafts = (
  unsaved: readonly SecretEntry[],
  drafts: SecretDrafts,
  environment: EnvironmentValues | undefined
): Record<string, SecretDraft> => {
  const started: Record<string, SecretDraft> = {};
  for (const entry of unsaved) {
    const draft = draftOf(withoutEnvironment(drafts), entry.name) ?? initialDraft(entry, environment);
    if (draft !== undefined) started[entry.name] = draft;
  }
  return started;
};

/** Each row's place, set once: open if it started without a value or with one for this machine. */
const rowOrder = (
  current: Readonly<Record<string, 'open' | 'filled'>>,
  entries: readonly SecretEntry[],
  inAws: ReadonlySet<string>,
  started: Record<string, SecretDraft>
) => {
  const next = { ...current };
  for (const entry of entries) {
    if (Object.hasOwn(next, entry.name)) continue;
    next[entry.name] = !inAws.has(entry.name) && startsOpen(draftOf(started, entry.name)) ? 'open' : 'filled';
  }
  return next;
};

/** The drafts to keep when `.env` was read again: typed and generated ones. */
export const withoutEnvironment = (drafts: SecretDrafts): SecretDrafts =>
  Object.fromEntries(Object.entries(drafts).filter(([, draft]) => draft !== undefined && draft.origin !== 'env'));
