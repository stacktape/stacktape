/**
 * "Get started" links (`#install`) land on the start card. Without this script the browser jumps to the card. With it:
 * when the card is already fully in view, only the focus moves, to the selected installer tab; on a computer, where the
 * card sits beside the headline, the page scrolls to the hero so the headline stays in view; on a phone, where the
 * card follows the words, the page scrolls to the card.
 */
const card = document.getElementById('install');
const hero = card?.closest('section.lv');

const phone = window.matchMedia('(max-width: 40rem)');
// The selected installer tab, or the selected way when "Sign up" is showing.
const focusInstaller = () => {
  const installer = phone.matches ? '[data-phone-install] button' : '[role="tab"][aria-selected="true"]';
  const target =
    card?.querySelector<HTMLElement>(`[data-panel="local"]:not([inert]) ${installer}`) ??
    card?.querySelector<HTMLElement>('[data-ways] [aria-selected="true"]');
  target?.focus({ preventScroll: true });
};

const inView = (element: Element) => {
  const box = element.getBoundingClientRect();
  const top = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
  return box.top >= top && box.bottom <= window.innerHeight;
};

if (card && hero) {
  // On a phone the header shows its own "Get started" once the command has scrolled away under it.
  const command = card.querySelector('[data-phone-install] .brand-command__field');
  const header = document.querySelector<HTMLElement>('.brand-header');
  if (command && header) {
    const headerHeight = 56;
    const observer = new IntersectionObserver(
      ([entry]) => header.toggleAttribute('data-past-install', entry.boundingClientRect.bottom <= headerHeight),
      { rootMargin: `-${headerHeight}px 0px 0px` }
    );
    observer.observe(command);
  }

  const besideHeadline = window.matchMedia('(min-width: 64.0625rem)');
  document.addEventListener('click', (event) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href$="#install"]');
    if (!link || new URL(link.href).pathname !== location.pathname) return;
    event.preventDefault();
    if (!inView(card)) (besideHeadline.matches ? hero : card).scrollIntoView({ block: 'start' });
    history.replaceState(null, '', '#install');
    focusInstaller();
  });
}

// A module, so its names stay its own.
export {};
