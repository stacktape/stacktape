/**
 * "Get started" links (`#install`) land on the start card. Without this script the browser jumps to the card. With it:
 * when the card is already fully in view, only the focus moves, to the selected installer tab; on a computer, where the
 * card sits beside the headline, the page scrolls to the hero so the headline stays in view; on a phone, where the
 * card follows the words, the page scrolls to the card and the focus moves to its "Sign up".
 */
import { WAY_TABS_ID } from './way-tabs-id';

const card = document.getElementById('install');
const hero = card?.closest('section.lb');

const phone = window.matchMedia('(max-width: 40rem)');
const focusInstaller = () => {
  const target = phone.matches ? '[data-phone-start] a' : '.brand-command [role="tab"][aria-selected="true"]';
  card?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
};

const inView = (element: Element) => {
  const box = element.getBoundingClientRect();
  const top = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
  return box.top >= top && box.bottom <= window.innerHeight;
};

if (card && hero) {
  // On a phone the header shows its own "Sign up" once the hero's has scrolled under the header.
  const signUp = card.querySelector('[data-phone-start] a');
  const header = document.querySelector<HTMLElement>('.brand-header');
  if (signUp && header) {
    const headerHeight = 56;
    const observer = new IntersectionObserver(
      ([entry]) => header.toggleAttribute('data-past-install', entry.boundingClientRect.bottom <= headerHeight),
      { rootMargin: `-${headerHeight}px 0px 0px` }
    );
    observer.observe(signUp);
  }

  const besideHeadline = window.matchMedia('(min-width: 64.0625rem)');
  document.addEventListener('click', (event) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href$="#install"]');
    if (!link || new URL(link.href).pathname !== location.pathname) return;
    event.preventDefault();
    // The command belongs to the local setup wizard: a jump to the card shows that way. A phone's card has one way.
    if (!phone.matches) card.querySelector<HTMLElement>(`#${WAY_TABS_ID}-tab-local[aria-selected="false"]`)?.click();
    if (!inView(card)) (besideHeadline.matches ? hero : card).scrollIntoView({ block: 'start' });
    history.replaceState(null, '', '#install');
    // The tabs show the local pane on their next render; until then nothing inside it can take the focus.
    requestAnimationFrame(focusInstaller);
  });
}
