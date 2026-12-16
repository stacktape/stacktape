import { useStore } from '@nanostores/react';
import { ctaPlacement, getConsoleUrl } from '@stacktape/analytics/marketing';
import { ButtonLink } from '@stacktape/ui-react/button';
import { $mobileNavOpen, toggleMobileNav } from '@/stores/mobile-nav';
import { DocSearch } from '@/components/Search/DocSearch';

const GITHUB_URL = 'https://github.com/stacktape/stacktape';

/**
 * The docs' header, on the same frame as the sidebar, as the Console's header and navigation rail: the wordmark with its
 * grey "Docs" label, the search field over the text column, and at the window's edge GitHub and the Console. A reader
 * of these docs has an account, so the button opens the Console. On phones the menu opens the navigation drawer.
 */
/** GitHub and the Console: at the header's right edge, and in the phone's drawer, where the header has no room. */
export function ConsoleLinks() {
  return (
    <>
      <a
        className="brand-link brand-link--muted docs-header__github"
        href={GITHUB_URL}
        target="_blank"
        rel="noopener noreferrer"
      >
        GitHub
      </a>
      <ButtonLink
        href={getConsoleUrl({ source: 'docs', placement: 'docs_header' })}
        variant="primary"
        className="brand-button"
        target="_blank"
        rel="noopener noreferrer"
      >
        Console
      </ButtonLink>
    </>
  );
}

export function Header() {
  const isMenuOpen = useStore($mobileNavOpen);

  return (
    <header {...ctaPlacement('docs_header')} className="docs-header">
      <div className="docs-header__inner">
        <a className="docs-home" href="/">
          <img src="/brand/logo-wordmark.svg" alt="Stacktape" width={132} height={32} />
          <span className="docs-home__label">Docs</span>
        </a>
        <div className="docs-header__search">
          <DocSearch />
        </div>
        <div className="docs-header__actions">
          <ConsoleLinks />
          <button
            type="button"
            className="docs-menu-toggle"
            aria-label="Navigation"
            aria-expanded={isMenuOpen}
            onClick={() => toggleMobileNav()}
          >
            <svg viewBox="0 0 20 20" width="20" height="20" fill="none" aria-hidden="true">
              {isMenuOpen ? (
                <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.6" />
              ) : (
                <path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="1.6" />
              )}
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
