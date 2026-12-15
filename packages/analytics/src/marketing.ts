import { ANALYTICS_EVENTS, type MarketingAnalyticsEventMap } from './events';

/** What the website and the docs measure alike: clicks on the links that matter and copied install commands. */

type CtaClick = MarketingAnalyticsEventMap[typeof ANALYTICS_EVENTS.marketingCtaClicked];
type InstallCopy = MarketingAnalyticsEventMap[typeof ANALYTICS_EVENTS.installCommandCopied];
export type MarketingPlacement = CtaClick['placement'];

export type TrackMarketingEvent = <TEvent extends keyof MarketingAnalyticsEventMap>(
  eventName: TEvent,
  properties: MarketingAnalyticsEventMap[TEvent]
) => void;

const PLACEMENT_ATTRIBUTE = 'data-cta-placement';

/** Marks an element, such as a page's header or hero, as the placement of the links and commands inside it. */
export const ctaPlacement = (placement: MarketingPlacement) => ({ [PLACEMENT_ATTRIBUTE]: placement });

const markedPlacement = (element: Element) =>
  element.closest(`[${PLACEMENT_ATTRIBUTE}]`)?.getAttribute(PLACEMENT_ATTRIBUTE) as
    | MarketingPlacement
    | null
    | undefined;

/** A link to the Console that says where the visitor came from. The sign-up page stores these parameters. */
export const getConsoleUrl = ({
  path = '/',
  source,
  placement
}: {
  path?: '/' | '/sign-up';
  source: 'website' | 'docs';
  placement: MarketingPlacement;
}) => `https://console.stacktape.com${path}?utm_source=${source}&utm_content=${placement}`;

type LinkAddress = Pick<HTMLAnchorElement, 'protocol' | 'hostname' | 'pathname' | 'hash'>;

/** What following a link means for us, or `null` for a link we do not count. `siteHostname` is the page's own host. */
export const getMarketingCta = (link: LinkAddress, siteHostname: string): CtaClick['cta'] | null => {
  const path = link.pathname.replace(/\/+$/, '');
  if (link.protocol === 'mailto:') return path === 'info@stacktape.com' ? 'contact' : null;
  switch (link.hostname) {
    case 'console.stacktape.com':
      if (path === '/sign-up') return 'sign_up';
      return path === '' || path === '/sign-in' ? 'console' : null;
    case 'github.com':
      return /^\/stacktape(\/|$)/i.test(path) ? 'github' : null;
    case 'cal.com':
      return 'book_call';
  }
  const isOwnPage = link.hostname === siteHostname;
  if (!isOwnPage && link.hostname !== 'docs.stacktape.com') return null;
  if (
    path === '/getting-started/quickstart' ||
    path === '/getting-started/coding-agent' ||
    path === '/getting-started/configure-your-stack' ||
    path === '/without-an-account/overview' ||
    path === '/cli/open-source-cli'
  ) {
    return 'get_started';
  }
  if (path === '/getting-started/starter-projects') return 'starter_projects';
  if (!isOwnPage) return 'docs';
  // A link to a place on a page is navigation, except the one to the home page's install command.
  if (link.hash) return link.hash === '#install' ? 'get_started' : null;
  return path === '/pricing' ? 'pricing' : null;
};

/** These leave for the product or the community wherever they stand. The rest count only inside a marked placement. */
const COUNTED_EVERYWHERE = new Set<CtaClick['cta']>(['sign_up', 'console', 'github', 'book_call']);

/** One listener for the whole page: it also covers links in Markdown and in islands that never hydrate. */
export const trackCtaClicks = ({
  track,
  defaultPlacement
}: {
  track: TrackMarketingEvent;
  defaultPlacement: MarketingPlacement;
}) => {
  const onClick = ({ target }: MouseEvent) => {
    const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null;
    // The home page's "Start on web" tab is a link too, but a click on it only switches the pane.
    if (!link || link.getAttribute('role') === 'tab') return;
    const cta = getMarketingCta(link, window.location.hostname);
    const placement = markedPlacement(link);
    if (!cta || (!placement && !COUNTED_EVERYWHERE.has(cta))) return;
    track(ANALYTICS_EVENTS.marketingCtaClicked, { cta, placement: placement ?? defaultPlacement });
  };
  // Captured on the way down, before a handler on the page can stop the event.
  document.addEventListener('click', onClick, { capture: true });
};

const INSTALL_METHODS: [RegExp, InstallCopy['method']][] = [
  [/^curl .*installs\.stacktape\.com/m, 'curl'],
  [/^(?:iex|irm|iwr|\$env:).*installs\.stacktape\.com/m, 'powershell'],
  [/^npx stacktape(?:@\S+)? init\b/m, 'npx'],
  [/^npm (?:install|i|add) .*\bstacktape\b/m, 'npm'],
  [/^pnpm (?:dlx stacktape(?:@\S+)? init\b|add .*\bstacktape\b)/m, 'pnpm'],
  [/^(?:bunx stacktape(?:@\S+)? init\b|bun add .*\bstacktape\b)/m, 'bun'],
  [/^uvx stacktape(?:@\S+)? init\b/m, 'uvx'],
  [/^uv (?:tool install|add) .*\bstacktape\b/m, 'uv']
];

/** How a copied command installs or first runs the CLI, or `null` when it does something else. */
export const getInstallMethod = (code: string) => INSTALL_METHODS.find(([pattern]) => pattern.test(code))?.[1] ?? null;

/** Reports a copied install command. Any other copied code is ignored. */
export const trackInstallCopy = ({
  track,
  code,
  element,
  defaultPlacement,
  method = getInstallMethod(code)
}: {
  track: TrackMarketingEvent;
  code: string;
  /** Where the command stands on the page. */
  element: Element | null | undefined;
  defaultPlacement: MarketingPlacement;
  method?: InstallCopy['method'] | null;
}) => {
  if (!method) return;
  track(ANALYTICS_EVENTS.installCommandCopied, {
    placement: (element && markedPlacement(element)) ?? defaultPlacement,
    method
  });
};
