import { DocSearch } from '../../Search/DocSearch';
import { SidebarNavigation } from '../SidebarNavigation/Sidebar';
import type { DocsVersion } from '@/site-config';
import type { DocPage } from '@/utils/docs-data';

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
      <div className="px-[var(--docs-gutter)] pt-[1.25rem] pb-[0.75rem]">
        <DocSearch />
      </div>
      <SidebarNavigation allDocPages={allDocPages} pathname={pathname} version={version} showOnSm />
    </div>
  );
}
