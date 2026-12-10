import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resourcesOf, workingYamlOf, type ConfigResources } from '../config-resources';
import type { ConfigProblem, ConfigTextEdit, WizardState } from '../session';

export type ConfigFormat = 'yaml' | 'typescript';

/**
 * Whether the file can be deployed.
 *
 * - `open`: it is the generated file, or an edit that works.
 * - `checking`: an edit nobody has answered for yet. It takes a second or two.
 * - `blocked`: a deploy would refuse it, or it cannot be read.
 */
export type ConfigGate = 'open' | 'checking' | 'blocked';

/** How long the text rests before the CLI hears of it. */
const SEND_AFTER_MS = 500;

/**
 * The configuration file as the page shows and edits it, in either format.
 *
 * The generated file is the composition's, in the format picked on the panel. Once the user types, their text is a
 * draft here at once and an edit on the CLI half a second later. The CLI compiles every edit: the diagram, the rows
 * and the price follow the last one that worked, and `gate` says whether the one on screen does.
 */
export const useConfigDraft = ({
  state,
  format,
  isTyping,
  onConfigText
}: {
  state: WizardState;
  /** The format picked on the panel, for a file nobody has edited. */
  format: ConfigFormat;
  /** Only the user's own typing is an edit; the reveal types into the editor too. */
  isTyping: () => boolean;
  /** Resolves once the CLI has the text, with false when it does not. */
  onConfigText: (edit: ConfigTextEdit) => Promise<unknown>;
}) => {
  const generated = state.composition?.configText;
  const edit = state.configEdit;
  const [draft, setDraft] = useState<{ format: ConfigFormat; text: string } | undefined>(undefined);
  /** What Undo brings back: the edits just discarded, or the file as it was in the other format. */
  const [undoable, setUndoable] = useState<{ format: ConfigFormat; text: string; of: 'discard' | 'convert' }>();
  const sendTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(sendTimer.current), []);

  const editedFormat: ConfigFormat | undefined =
    edit !== undefined ? (edit.typescript === undefined ? 'yaml' : 'typescript') : draft?.format;
  const generatedOf = useCallback(
    (of: ConfigFormat) => (of === 'yaml' ? generated?.yaml : generated?.typescript),
    [generated?.yaml, generated?.typescript]
  );
  const isEdited = edit !== undefined || (draft !== undefined && draft.text !== generatedOf(draft.format));
  /** The format the panel shows: the edited one while there is an edit, the picked one otherwise. */
  const shown: ConfigFormat = isEdited && editedFormat !== undefined ? editedFormat : format;
  const text =
    draft?.format === shown
      ? draft.text
      : shown === 'typescript'
        ? (edit?.typescript ?? generated?.typescript)
        : edit?.typescript === undefined
          ? (edit?.yaml ?? generated?.yaml)
          : generated?.yaml;

  const latest = useRef(draft);
  latest.current = draft;
  const send = useCallback(
    async (next: { format: ConfigFormat; text: string }) => {
      clearTimeout(sendTimer.current);
      sendTimer.current = undefined;
      const { format: of, text: typed } = next;
      const isSent = await onConfigText(
        typed === generatedOf(of) ? null : of === 'yaml' ? { yaml: typed } : { typescript: typed }
      );
      // The CLI has it now, and what it made of it is the file; anything typed since is a draft of its own.
      if (isSent !== false && latest.current === next) setDraft(undefined);
    },
    [generatedOf, onConfigText]
  );
  const sendRef = useRef(send);
  sendRef.current = send;

  const change = (next: string) => {
    if (!isTyping()) return;
    const typed = { format: shown, text: next };
    latest.current = typed;
    setDraft(typed);
    setUndoable(undefined);
    clearTimeout(sendTimer.current);
    sendTimer.current = setTimeout(() => void sendRef.current(typed), SEND_AFTER_MS);
  };
  /** Sends what was just typed without waiting, before a change that has to be made to it. */
  const flush = () => {
    if (sendTimer.current !== undefined && latest.current !== undefined) void sendRef.current(latest.current);
  };
  const leave = (to: ConfigTextEdit, of: 'discard' | 'convert') => {
    clearTimeout(sendTimer.current);
    sendTimer.current = undefined;
    if (text !== undefined) setUndoable({ format: shown, text, of });
    latest.current = undefined;
    setDraft(undefined);
    void onConfigText(to);
  };
  const discard = () => leave(null, 'discard');
  /** Rewrites the edited file in the other format. */
  const convert = (to: ConfigFormat) => leave({ format: to }, 'convert');
  const undo = () => {
    if (undoable === undefined) return;
    const restored = { format: undoable.format, text: undoable.text };
    latest.current = restored;
    setUndoable(undefined);
    setDraft(restored);
    void send(restored);
  };

  // The diagram, the labels and the settings follow the file that works.
  const workingYaml = workingYamlOf(state);
  const resources: ConfigResources = useMemo(
    () => resourcesOf(state),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the two parts of the state it reads.
    [workingYaml, state.composition?.resources]
  );

  const gate: ConfigGate =
    draft !== undefined
      ? 'checking'
      : edit === undefined
        ? 'open'
        : edit.error !== undefined || edit.check === 'invalid'
          ? 'blocked'
          : edit.check === 'checking'
            ? 'checking'
            : 'open';
  /** What keeps the file from being deployed, once the CLI has answered for what is on screen. */
  const problems: ConfigProblem[] = useMemo(() => {
    if (draft !== undefined || edit === undefined) return [];
    if (edit.error !== undefined) {
      return [{ message: edit.error, ...(edit.errorLine === undefined ? {} : { line: edit.errorLine }) }];
    }
    return edit.check === 'invalid' ? (edit.problems ?? []) : [];
  }, [draft, edit]);

  return {
    shown,
    text,
    /** The generated file in the shown format, what an edit is compared with. */
    generatedText: generatedOf(shown),
    isEdited,
    editedFormat,
    gate,
    problems,
    /** The text does not parse, or does not run. */
    isUnreadable: draft === undefined && edit?.error !== undefined,
    /** Why the last change asked for outside the text was not made to it. */
    refused: draft === undefined ? edit?.refused : undefined,
    /** Text on screen that the CLI has not answered for. */
    isPending: draft !== undefined,
    /** The configuration the CLI holds, as YAML: what is compiled and deployed. */
    sourceYaml: edit?.yaml ?? generated?.yaml,
    resources,
    /** What Undo would bring back, until the text changes again. */
    undoable: draft === undefined && (undoable?.of === 'convert') === (edit !== undefined) ? undoable?.of : undefined,
    change,
    flush,
    discard,
    convert,
    undo
  };
};
