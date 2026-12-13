import type { DocsVersion } from '@/site-config';
import { V3_BASE, v3EquivalentOf, v4EquivalentOf } from '@/utils/v3-archive-routes';

/**
 * The sidebar's one link between the current docs and the frozen v3 archive. On v4 pages it is a quiet line at the
 * bottom of the tree; on v3 pages it leads back to v4. Both lead to the page on the same topic when the other version
 * has one. Each version is a full page load, because the other version brings its own sidebar.
 */
export function OtherVersionLink({ version, pathname }: { version: DocsVersion; pathname: string }) {
  if (version === 'v3') {
    const href = v4EquivalentOf(pathname.slice(V3_BASE.length) || '/') ?? '/';
    return (
      <a href={href} data-astro-reload className="stp-version-link stp-version-link--back">
        <span aria-hidden>←</span> Current docs (v4)
      </a>
    );
  }
  return (
    <a href={v3EquivalentOf(pathname) ?? `${V3_BASE}/`} data-astro-reload className="stp-version-link">
      Stacktape v3 docs
    </a>
  );
}
