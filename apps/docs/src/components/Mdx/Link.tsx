import type { CSSProperties, ReactNode } from 'react';
import { linkClassName } from '@stacktape/ui-react/link';
import { ensureTrailingSlash, isExternalHref } from '@/utils/seo';

// Plain anchor used for any explicit <Link> in components. Internal navigation smoothness and
// prefetch come globally from Astro's <ClientRouter />, so no router is needed here. It is a link in running text
// unless the caller passes a `className`: the sidebar's rows and the pager are links with a look of their own.
export function Link({
  children,
  href,
  className,
  style
}: {
  children: ReactNode;
  href: string;
  className?: string;
  style?: CSSProperties;
}) {
  const cls = className ?? linkClassName({ tone: 'text' });

  return isExternalHref(href) ? (
    <a className={cls} style={style} href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    <a className={cls} style={style} href={ensureTrailingSlash(href.replace(/\.mdx?$/, ''))}>
      {children}
    </a>
  );
}
