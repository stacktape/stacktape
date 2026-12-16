import { MorphIcon } from 'morphicons/react';
import { useEffect, useRef, useState } from 'react';
import type { ButtonVariant } from '../button/Button.js';
import { Button } from '../button/Button.js';
import { IconButton } from '../icon-button/IconButton.js';
import { Tooltip, type TooltipPlacement } from '../tooltip/Tooltip.js';
import { COPY_FEEDBACK_MS, COPY_ICON_PATH, copyStateText, copyToClipboard, type CopyState } from './copy-feedback.js';

/** What gets copied: the text itself, or a function that loads it on click (a secret, a generated handoff). */
export type CopySource = string | (() => Promise<string>);

/** What a person does when the browser refuses the clipboard. */
export const CLIPBOARD_BLOCKED = 'The browser blocked the clipboard. Select the text and copy it with Ctrl+C or Cmd+C.';

/**
 * Copies on demand and holds the outcome for {@link COPY_FEEDBACK_MS}. A refused clipboard or a value that fails to load
 * is a designed state: the icon becomes a cross, and `onFailure` hears why so the host can say how to copy by hand.
 */
export function useCopy(source: CopySource, onFailure?: (message: string) => void, onCopy?: () => void) {
  const [state, setState] = useState<CopyState>('idle');
  const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(resetTimer.current), []);

  const settle = (next: 'copied' | 'failed') => {
    setState(next);
    resetTimer.current = setTimeout(() => setState('idle'), COPY_FEEDBACK_MS);
  };

  const copy = async () => {
    clearTimeout(resetTimer.current);
    if (typeof source !== 'string') setState('loading');
    let text: string;
    try {
      text = typeof source === 'string' ? source : await source();
    } catch {
      onFailure?.("Couldn't load the value to copy. Try again.");
      return settle('failed');
    }
    if (await copyToClipboard(text)) {
      onCopy?.();
      return settle('copied');
    }
    onFailure?.(CLIPBOARD_BLOCKED);
    settle('failed');
  };

  return { state, copy };
}

/**
 * The copy icon. Its outline turns into a check mark after a copy, or a cross after a failure, and back
 * (`copy-feedback.ts` does the same to one drawn on the server).
 */
export function CopyStateIcon({ state, size = 16 }: { state: CopyState; size?: number }) {
  return (
    <span className="stp-ui-copy-icon" data-copy-state={state} style={{ width: size, height: size }}>
      <MorphIcon icon={COPY_ICON_PATH[state]} reducedMotion="user" size={size} />
    </span>
  );
}

/** Tells screen readers what happened; the button's own name stays "Copy …". */
export function CopyAnnouncement({ state }: { state: CopyState }) {
  return (
    <output aria-live="polite" className="stp-ui-visually-hidden">
      {copyStateText(state)}
    </output>
  );
}

/**
 * A labelled copy button. The label changes to `copiedLabel` while the check mark shows. Both labels share one grid
 * cell, so the button keeps the width of the longer one instead of jumping. A failure keeps the label: the cross and
 * `onFailure` explain it.
 */
export function CopyButton({
  value,
  label = 'Copy',
  copiedLabel = 'Copied',
  ariaLabel,
  variant = 'secondary',
  iconSize = 16,
  className,
  onFailure
}: {
  value: CopySource;
  label?: string;
  copiedLabel?: string;
  /** The accessible name when the label alone does not say what is copied: "Copy the deploy command". */
  ariaLabel?: string;
  variant?: ButtonVariant;
  iconSize?: number;
  className?: string;
  onFailure?: (message: string) => void;
}) {
  const { state, copy } = useCopy(value, onFailure);
  return (
    <>
      <Button
        {...(ariaLabel === undefined ? {} : { 'aria-label': ariaLabel })}
        className={['stp-ui-copy-button', className].filter(Boolean).join(' ')}
        icon={<CopyStateIcon size={iconSize} state={state} />}
        isLoading={state === 'loading'}
        onClick={() => void copy()}
        variant={variant}
      >
        <span className="stp-ui-copy-button__label" data-reserved={state === 'copied' ? label : copiedLabel}>
          <span>{state === 'copied' ? copiedLabel : label}</span>
        </span>
      </Button>
      <CopyAnnouncement state={state} />
    </>
  );
}

/**
 * An icon-only copy button. Its tooltip follows the state (Copy, Copied, or how to copy by hand); its accessible name
 * stays `label`.
 */
export function CopyIconButton({
  value,
  label,
  tooltip = 'Copy',
  tooltipPlacement = 'top',
  size = 28,
  iconSize = 16,
  variant = 'plain',
  className,
  onCopy,
  onFailure
}: {
  value: CopySource;
  /** The accessible name, such as "Copy the deploy command". */
  label: string;
  /** `null` for no tooltip, where the icon alone is enough and a tooltip would cover what it copies. */
  tooltip?: string | null;
  tooltipPlacement?: TooltipPlacement;
  size?: number;
  iconSize?: number;
  variant?: ButtonVariant;
  className?: string;
  /** The value is on the clipboard. */
  onCopy?: () => void;
  onFailure?: (message: string) => void;
}) {
  const [failure, setFailure] = useState<string | undefined>();
  const { state, copy } = useCopy(
    value,
    (message) => {
      setFailure(message);
      onFailure?.(message);
    },
    onCopy
  );
  const button = (
    <IconButton
      className={['stp-ui-copy-button', className].filter(Boolean).join(' ')}
      icon={<CopyStateIcon size={iconSize} state={state} />}
      label={label}
      onClick={() => void copy()}
      size={size}
      variant={variant}
    />
  );
  return (
    <>
      {tooltip === null ? (
        button
      ) : (
        <Tooltip
          content={state === 'copied' ? 'Copied' : state === 'failed' ? (failure ?? 'Copy failed') : tooltip}
          hideOnClick={false}
          placement={tooltipPlacement}
        >
          {button}
        </Tooltip>
      )}
      <CopyAnnouncement state={state} />
    </>
  );
}
