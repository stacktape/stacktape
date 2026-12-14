import { ctaPlacement } from '@stacktape/analytics/marketing';
import { ConsoleLinks } from '@/components/Header/Header';
import { SidebarNavigation } from '../SidebarNavigation/Sidebar';
import type { DocsVersion } from '@/site-config';
import type { DocPage } from '@/utils/docs-data';

// Search stays in the header, as an icon. The drawer holds the navigation and, below it, the header's links that a
// phone's header has no room for.
export function MobileHamburgerNavigation({
  allDocPages,
  pathname,
  version = 'v4'
}: {
  allDocPages: DocPage[];
  pathname?: string;
  version?: DocsVersion;
}) {
  return (
    <div className="docs-mobile-nav">
      <SidebarNavigation allDocPages={allDocPages} pathname={pathname} version={version} showOnSm />
      <div {...ctaPlacement('docs_header')} className="docs-mobile-nav__links">
        <ConsoleLinks />
      </div>
    </div>
  );
}
