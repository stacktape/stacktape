import { useEffect, useState, type ReactNode } from 'react';
import { useIsPast } from '../use-is-past';

/** How long after a part appears a change nobody asked for is still the screen being shown, its data arriving. */
const SHOWING_MS = 1000;

/** The page's own clock, which the gestures are noted by. */
const pageClock = () => performance.now();

/** When the person last pressed a key, a mouse button or the screen anywhere on the page. */
let lastGesture = Number.NEGATIVE_INFINITY;
let isListening = false;

/** Starts noting the person's presses, once, from the first `Expand` on the page. */
const listenForGestures = () => {
  if (isListening) return;
  isListening = true;
  const note = () => {
    lastGesture = performance.now();
  };
  for (const type of ['pointerdown', 'keydown'] as const) {
    window.addEventListener(type, note, { capture: true, passive: true });
  }
};

/**
 * Content that opens and closes by growing to its height and shrinking back, the one expand animation of the wizard.
 * Closed content is not rendered; it stays mounted only until it has finished closing, so a closed part costs nothing
 * and is out of the tab order and the accessibility tree.
 *
 * It moves for a change the person made, or one that follows from it: anything after they pressed something since it
 * appeared ("Change", Deploy, a sign-in whose answer opens it), and anything later than the screen's first second (a
 * deploy step that opens as the deploy reaches it). In that first second, with nothing pressed, a change is the screen
 * still being shown, its own data arriving: the part is simply open or closed, after a reload and on coming back from
 * another step too. A part that grows by itself while the page loads reads as the page moving, not as an answer.
 */
export function Expand({
  isOpen,
  id,
  className,
  children
}: {
  isOpen: boolean;
  /** For the `aria-controls` of the control that opens it. */
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const [appearedAt] = useState(() => performance.now());
  const isShowingOver = useIsPast(appearedAt + SHOWING_MS, pageClock);
  const [isMounted, setMounted] = useState(isOpen);
  const [shownOpen, setShownOpen] = useState(isOpen);
  const [isAnimated, setAnimated] = useState(false);
  // Adjusted while rendering, so the content is there in the same paint that starts the opening.
  if (isOpen !== shownOpen) {
    const moves = lastGesture > appearedAt || isShowingOver;
    setShownOpen(isOpen);
    setAnimated(moves);
    // Closed without moving, no transition ends to take the content away.
    if (!isOpen && !moves) setMounted(false);
  }
  if (isOpen && !isMounted) setMounted(true);
  useEffect(listenForGestures, []);
  return (
    <div
      className={`w-expand${className === undefined ? '' : ` ${className}`}`}
      data-open={isOpen ? '' : undefined}
      data-still={isAnimated ? undefined : ''}
      id={id}
      inert={!isOpen}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && event.propertyName === 'grid-template-rows' && !isOpen) {
          setMounted(false);
        }
      }}
    >
      <div className="w-expand-inner">{isMounted ? children : null}</div>
    </div>
  );
}
