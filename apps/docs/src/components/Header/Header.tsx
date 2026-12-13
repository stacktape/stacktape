import { useStore } from '@nanostores/react';
import { ctaPlacement, getConsoleUrl } from '@stacktape/analytics/marketing';
import { ButtonLink } from '@stacktape/ui-react/button';
import { $mobileNavOpen, toggleMobileNav } from '@/stores/mobile-nav';
import { DocSearch } from '@/components/Search/DocSearch';

const GITHUB_URL = 'https://github.com/stacktape/stacktape';

/**
 * The docs' header: the website's bar (its surface, line, logo and the small "Sign up") with the docs' own needs, the
 * search field and, on phones, the menu that opens the navigation drawer. The wordmark and its grey "Docs" label lead
 * to the docs home.
 */
export function Header() {
  const isMenuOpen = useStore($mobileNavOpen);

  return (
    <header {...ctaPlacement('docs_header')} className="docs-header">
      <div className="docs-header__inner">
        <a className="docs-home" href="/">
          <img src="/brand/logo-wordmark.svg" alt="Stacktape" width={132} height={32} />
          <span className="tape tape--label tape--gray">Docs</span>
        </a>
        <div className="docs-header__search">
          <div>
            <DocSearch />
          </div>
        </div>
        <div className="docs-header__actions">
          <nav className="docs-header__links" aria-label="Stacktape">
            <a className="brand-link brand-link--muted" href="https://stacktape.com">
              stacktape.com
            </a>
            <a className="brand-link brand-link--muted" href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
              GitHub
            </a>
            <a
              className="brand-link brand-link--muted"
              href={getConsoleUrl({ source: 'docs', placement: 'docs_header' })}
              target="_blank"
              rel="noopener noreferrer"
            >
              Console
            </a>
          </nav>
          <ButtonLink
            href={getConsoleUrl({ path: '/sign-up', source: 'docs', placement: 'docs_header' })}
            variant="primary"
            className="brand-button"
            target="_blank"
            rel="noopener noreferrer"
          >
            Sign up
          </ButtonLink>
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
