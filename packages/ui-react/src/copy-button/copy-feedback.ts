/*
 * What every copy button shares, without React, so markup drawn on the server (a documentation site's code examples) can
 * copy and show the result with the same icon as the React buttons in `CopyButton.tsx`.
 */

export type CopyState = 'idle' | 'loading' | 'copied' | 'failed';

/** How long the check mark (or the failure cross) stays before the copy icon comes back. */
export const COPY_FEEDBACK_MS = 1500;

const COPY_PATH =
  'M4 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1zM9 9V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-5';

/** The outlines the icon turns into one another, on a 24 px grid. They are the Console's (`Misc/CopyButton.tsx`). */
export const COPY_ICON_PATH: Record<CopyState, string> = {
  idle: COPY_PATH,
  loading: COPY_PATH,
  copied: 'M5.5 12.5l4.5 4.5 9-9',
  failed: 'M7 7l10 10M17 7 7 17'
};

export const copyStateText = (state: CopyState) =>
  state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : '';

/**
 * Puts text on the clipboard. The async clipboard API first; where a browser refuses it (an insecure origin, an old
 * engine), a selected temporary field and `copy`. Focus goes back where it was, so the next Tab does not start at the
 * page's top. False when both are refused.
 */
export const copyToClipboard = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    // Fixed, so selecting it never scrolls the page.
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.append(field);
    field.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      field.remove();
      focused?.focus({ preventScroll: true });
    }
  }
};

/** Loads what morphs a server-drawn icon. Call it when a pointer or the focus reaches a button, ahead of the click. */
export const loadCopyMorph = () => import('morphicons/dom');

const morphs = new WeakMap<Element, ReturnType<Awaited<ReturnType<typeof loadCopyMorph>>['createMorph']>>();

/**
 * Shows a state on a server-drawn copy button (`CopyStateIcon` with `CopyAnnouncement` after the button): the icon's
 * outline turns into the state's, and screen readers hear it.
 */
export const showCopyState = async (button: HTMLElement, state: CopyState) => {
  const announcement = button.parentElement?.querySelector('output');
  if (announcement) announcement.textContent = copyStateText(state);
  const icon = button.querySelector<HTMLElement>('.stp-ui-copy-icon');
  const path = icon?.querySelector('path');
  if (!icon || !path) return;
  icon.dataset.copyState = state;
  const { createMorph } = await loadCopyMorph();
  let morph = morphs.get(path);
  if (!morph) {
    morph = createMorph(path, COPY_ICON_PATH.idle, { reducedMotion: 'user' });
    morphs.set(path, morph);
  }
  // The button may have moved on while the morph loaded.
  morph.morphTo(COPY_ICON_PATH[(icon.dataset.copyState as CopyState | undefined) ?? state]);
};
