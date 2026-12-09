/**
 * What a rail (`Rail.astro`) does beyond scrolling, which the browser does by itself:
 *
 * - The index names the cards in view (bright, over a thin teal line), and a click on a name brings its card to the
 *   frame's left edge. The two buttons move one card and are disabled at the row's ends.
 * - A mouse can drag the row. Touch, trackpads and the wheel use native scrolling, and vertical page scrolling is
 *   never intercepted.
 * - With a card focused, the left and right arrow keys move to its neighbour.
 * - A card with an animation plays it once when the pointer or the keyboard reaches it, and once on a touch screen
 *   when it comes into view. Nothing plays for someone who asked for reduced motion.
 */

/** The share of a card's width that has to be inside the window for the index to count it as in view. */
const IN_VIEW = 0.6;
/** How far the mouse moves with its button down before the row follows it. */
const DRAG_START = 5;
/** How far past a card's edge a drag has to end to settle on the next card, as a share of a card's width. */
const DRAG_BIAS = 0.3;

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function mount(rail: HTMLElement) {
  const track = rail.querySelector<HTMLElement>('[data-rail-track]');
  const index = rail.querySelector<HTMLElement>('.rail__index');
  const cards = [...rail.querySelectorAll<HTMLElement>('[data-rail-card]')];
  const names = [...rail.querySelectorAll<HTMLButtonElement>('[data-rail-to]')];
  const steps = [...rail.querySelectorAll<HTMLButtonElement>('[data-rail-step]')];
  const first = cards[0];
  if (!track || !index || !first) return;

  const end = () => track.scrollWidth - track.clientWidth;
  /** Where the row stands with each card at the frame's left edge, or as near to it as the row scrolls. */
  const stops = () => cards.map((card) => Math.min(card.offsetLeft - first.offsetLeft, end()));
  const nearestStop = (left: number) =>
    stops().reduce((best, stop) => (Math.abs(stop - left) < Math.abs(best - left) ? stop : best));
  const go = (left: number) => track.scrollTo({ left, behavior: reducedMotion() ? 'auto' : 'smooth' });

  let lead = -1;
  const sync = () => {
    const view = track.getBoundingClientRect();
    const inView = cards.map((card) => {
      const box = card.getBoundingClientRect();
      return (Math.min(box.right, view.right) - Math.max(box.left, view.left)) / box.width >= IN_VIEW;
    });
    const from = inView.indexOf(true);
    const to = inView.lastIndexOf(true);
    for (const [at, name] of names.entries()) {
      name.toggleAttribute('data-in-view', inView[at] === true);
      if (at === from) name.setAttribute('aria-current', 'true');
      else name.removeAttribute('aria-current');
    }
    const [start, last] = [names[from], names[to]];
    if (start && last) {
      index.style.setProperty('--rail-thumb-at', `${start.offsetLeft}px`);
      index.style.setProperty('--rail-thumb-size', `${last.offsetLeft + last.offsetWidth - start.offsetLeft}px`);
      // On a phone the names scroll too: the first name in view stays in sight.
      if (from !== lead && index.scrollWidth > index.clientWidth) {
        index.scrollTo({ left: start.offsetLeft - 20, behavior: lead < 0 || reducedMotion() ? 'auto' : 'smooth' });
      }
      lead = from;
    }
    for (const button of steps) {
      button.disabled = Number(button.dataset.railStep) < 0 ? track.scrollLeft <= 1 : track.scrollLeft >= end() - 1;
    }
  };

  let frame = 0;
  const syncSoon = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(sync);
  };
  track.addEventListener('scroll', syncSoon, { passive: true });
  new ResizeObserver(syncSoon).observe(track);
  void document.fonts.ready.then(syncSoon);
  sync();

  for (const [at, name] of names.entries()) {
    name.addEventListener('click', () => go(stops()[at] ?? 0));
  }
  for (const button of steps) {
    button.addEventListener('click', () => {
      const here = track.scrollLeft;
      const next =
        Number(button.dataset.railStep) > 0
          ? stops().find((stop) => stop > here + 1)
          : stops().findLast((stop) => stop < here - 1);
      if (next !== undefined) go(next);
    });
  }

  track.addEventListener('keydown', (event) => {
    const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const at = cards.indexOf(event.target as HTMLElement);
    const next = cards[at + by];
    if (by === 0 || at < 0 || !next) return;
    event.preventDefault();
    next.focus({ preventScroll: true });
    go(stops()[at + by] ?? 0);
  });

  // Dragging with a mouse. The row follows the pointer without snapping, then settles on a card.
  let drag: { pointer: number; x: number; left: number; moved: boolean } | undefined;
  const settled = () => rail.removeAttribute('data-dragging');
  track.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    drag = { pointer: event.pointerId, x: event.clientX, left: track.scrollLeft, moved: false };
  });
  track.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const by = event.clientX - drag.x;
    if (!drag.moved) {
      if (Math.abs(by) < DRAG_START) return;
      drag.moved = true;
      track.setPointerCapture(drag.pointer);
      getSelection()?.removeAllRanges();
      rail.toggleAttribute('data-dragging', true);
    }
    track.scrollLeft = drag.left - by;
  });
  const drop = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { moved, left } = drag;
    drag = undefined;
    if (!moved) return;
    const here = track.scrollLeft;
    const target = nearestStop(here + Math.sign(here - left) * first.offsetWidth * DRAG_BIAS);
    if (Math.abs(target - here) < 1) return settled();
    track.addEventListener('scrollend', settled, { once: true });
    setTimeout(settled, 800);
    go(target);
  };
  track.addEventListener('pointerup', drop);
  track.addEventListener('pointercancel', drop);
  track.addEventListener('dragstart', (event) => event.preventDefault());

  const play = (card: HTMLElement) => {
    const length = Number(card.dataset.railMotion);
    if (!length || reducedMotion() || card.hasAttribute('data-play')) return;
    card.toggleAttribute('data-play', true);
    setTimeout(() => card.removeAttribute('data-play'), length);
  };
  for (const card of cards) {
    card.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse' && !drag?.moved) play(card);
    });
    card.addEventListener('focus', () => {
      if (card.matches(':focus-visible')) play(card);
    });
  }
  if (matchMedia('(hover: none)').matches) {
    const seen = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries) {
          if (!isIntersecting) continue;
          seen.unobserve(target);
          play(target as HTMLElement);
        }
      },
      { threshold: 0.75 }
    );
    for (const card of cards) seen.observe(card);
  }
}

/** Wires every rail on the page that is not wired yet. */
export function mountRails() {
  for (const rail of document.querySelectorAll<HTMLElement>('[data-rail]:not([data-rail-ready])')) {
    rail.toggleAttribute('data-rail-ready', true);
    mount(rail);
  }
}
