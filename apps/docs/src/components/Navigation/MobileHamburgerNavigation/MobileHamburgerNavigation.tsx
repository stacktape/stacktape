import { useStore } from '@nanostores/react';
import clsx from 'clsx';
import { $mobileNavOpen } from '@/stores/mobile-nav';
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
  const isOpen = useStore($mobileNavOpen);

  return (
    <div className={clsx('hidden basis-full flex-col', isOpen ? 'max-[795px]:!flex' : 'max-[795px]:!hidden')}>
      <div className="px-[var(--docs-gutter)] pt-[1.25rem] pb-[0.75rem]">
        <DocSearch placeholder="Search the docs" />
      </div>
      <SidebarNavigation allDocPages={allDocPages} pathname={pathname} version={version} showOnSm />
    </div>
  );
}
