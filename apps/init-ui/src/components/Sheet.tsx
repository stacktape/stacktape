import { useLayer } from '@stacktape/ui-react/layer';
import { useEffect, useRef, useState, type ReactNode } from 'react';

/** How long a sheet takes to slide out (`.w-sheet` in `styles.css`). */
const CLOSE_MS = 180;

/**
 * A panel that slides in from the right over the page, between the header and the bottom bar, and closes back to it:
 * one resource's settings, or the file. Escape closes it; what a click outside does is the page's to say (a resource's
 * sheet leaves the picture beside it usable, the file's covers the page with `SheetScrim`). The keyboard moves into
 * it when it opens, and back to what opened it when it closes.
 */
export function Sheet({
  isOpen,
  label,
  size,
  onClose,
  returnFocus,
  focusKey,
  isDocked = false,
  isHidden = false,
  id,
  className,
  children
}: {
  isOpen: boolean;
  label: string;
  size: 'resource' | 'file';
  onClose: () => void;
  /** What gets the keyboard back when the sheet closes. */
  returnFocus: () => HTMLElement | SVGElement | null | undefined;
  /** What the sheet is about; when it changes while the sheet is open, the keyboard comes to it again. */
  focusKey?: string | undefined;
  /**
   * An ordinary panel of the page for now (the file while the analysis writes it). What is in a sheet with this prop
   * stays mounted whether it is docked, open or closed.
   */
  isDocked?: boolean | undefined;
  /** Docked and not shown: the phone shows the picture or the file. */
  isHidden?: boolean;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const element = useRef<HTMLElement>(null);
  const isSheet = !isDocked;
  const isShown = isSheet && isOpen;
  const [isClosing, setClosing] = useState(false);
  const wasShown = useRef(isShown);
  // Adjusted while rendering, so a closing sheet never blinks out for a frame.
  if (wasShown.current !== isShown) {
    wasShown.current = isShown;
    setClosing(!isShown && isSheet);
  }
  useEffect(() => {
    if (!isClosing) return;
    const timer = setTimeout(() => setClosing(false), CLOSE_MS);
    return () => clearTimeout(timer);
  }, [isClosing]);

  useLayer(isShown, 'popup', onClose);

  const returnFocusRef = useRef(returnFocus);
  returnFocusRef.current = returnFocus;
  const hadFocus = useRef(false);
  useEffect(() => {
    if (isShown) {
      hadFocus.current = true;
      const sheet = element.current;
      // Another subject starts at its top.
      if (focusKey !== undefined) sheet?.scrollTo({ top: 0 });
      if (sheet !== null && !sheet.contains(document.activeElement)) sheet.focus({ preventScroll: true });
      return;
    }
    if (!hadFocus.current) return;
    hadFocus.current = false;
    // Only when the sheet had the keyboard: closed by a click on something else, that has it now.
    const active = document.activeElement;
    if (active === null || active === document.body || element.current?.contains(active) === true) {
      returnFocusRef.current()?.focus({ preventScroll: true });
    }
  }, [isShown, focusKey]);

  const state = isDocked ? 'docked' : isShown ? 'open' : isClosing ? 'closing' : 'closed';
  return (
    <section
      aria-label={label}
      className={['w-sheet', className ?? ''].filter(Boolean).join(' ')}
      data-size={size}
      data-state={state}
      hidden={isHidden}
      id={id}
      inert={state === 'closing' || state === 'closed'}
      ref={element}
      role={isDocked ? undefined : 'dialog'}
      tabIndex={isDocked ? undefined : -1}
    >
      {children}
    </section>
  );
}

/** What the file's sheet lies on: the page under it, dimmed. A click on it closes the sheet. */
export function SheetScrim({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return <div aria-hidden className="w-sheet-scrim" data-open={isOpen ? 'true' : undefined} onClick={onClose} />;
}
