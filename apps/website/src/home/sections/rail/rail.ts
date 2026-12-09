/**
 * What a rail (`Rail.astro`) does beyond scrolling, which the browser does by itself:
 *
 * - It tells the styles how far the row has scrolled and how far it still can. From that the cards fade out at an
 *   edge the row goes on past, the two buttons show only where they lead somewhere, and the line under the row shows
 *   the part in view. The buttons move one card.
 * - The first time the row comes into view, its cards arrive from the right.
 * - A mouse can drag the row. Touch, trackpads and the wheel use native scrolling, and vertical page scrolling is
 *   never intercepted.
 * - With a card focused, the left and right arrow keys move to its neighbour.
 * - A card with an animation plays it once when the pointer or the keyboard reaches it, and once on a touch screen
 *   when it comes into view. Nothing plays for someone who asked for reduced motion.
 */

/** How many cards arrive one after another when the row first comes into view; the rest arrive with the last. */
const ARRIVE_IN_TURN = 4;
/** How far the mouse moves with its button down before the row follows it. */
const DRAG_START = 5;
/** How far past a card's edge a drag has to end to settle on the next card, as a share of a card's width. */
const DRAG_BIAS = 0.3;

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function mount(rail: HTMLElement) {
  const track = rail.querySelector<HTMLElement>('[data-rail-track]');
  const thumb = rail.querySelector<HTMLElement>('.rail__thumb');
  const cards = [...rail.querySelectorAll<HTMLElement>('[data-rail-card]')];
  const steps = [...rail.querySelectorAll<HTMLButtonElement>('[data-rail-step]')];
  const first = cards[0];
  if (!track || !first) return;

  const end = () => track.scrollWidth - track.clientWidth;
  /** How far right of the frame's edge a card stops once the row has scrolled: `--rail-lead` in `rail.css`. */
  const lead = () => Math.max(0, parseFloat(getComputedStyle(rail).getPropertyValue('--rail-edge')) - first.offsetLeft);
  /** Where the row stands with each card in front, or as near to it as the row scrolls. */
  const stops = () => {
    const [room, by] = [end(), first.offsetLeft + lead()];
    return cards.map((card) => Math.min(Math.max(card.offsetLeft - by, 0), room));
  };
  const nearestStop = (left: number) =>
    stops().reduce((best, stop) => (Math.abs(stop - left) < Math.abs(best - left) ? stop : best));
  const go = (left: number) => track.scrollTo({ left, behavior: reducedMotion() ? 'auto' : 'smooth' });

  const sync = () => {
    const [left, room] = [track.scrollLeft, end()];
    track.style.setProperty('--rail-scrolled', `${Math.max(left, 0)}px`);
    track.style.setProperty('--rail-ahead', `${Math.max(room - left, 0)}px`);
    thumb?.style.setProperty('--rail-seen', String(track.clientWidth / track.scrollWidth));
    thumb?.style.setProperty('--rail-at', String(room > 0 ? Math.min(Math.max(left / room, 0), 1) : 0));
    rail.toggleAttribute('data-rail-fits', room <= 1);
    for (const button of steps) {
      button.disabled = Number(button.dataset.railStep) < 0 ? left <= 1 : left >= room - 1;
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

  if (!reducedMotion() && track.getBoundingClientRect().top > innerHeight) {
    for (const [at, card] of cards.entries())
      card.style.setProperty('--rail-nth', String(Math.min(at, ARRIVE_IN_TURN)));
    rail.toggleAttribute('data-rail-wait', true);
    const arrive = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        arrive.disconnect();
        rail.removeAttribute('data-rail-wait');
      },
      { threshold: 0.3 }
    );
    arrive.observe(track);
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
