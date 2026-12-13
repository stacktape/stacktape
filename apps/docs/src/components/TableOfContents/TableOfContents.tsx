import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import type { TableOfContentsItem } from '@/utils/docs-data';

const INDENT_PX = 12;

export function TableOfContents({ tableOfContents: rawToc }: { tableOfContents: TableOfContentsItem[] }) {
  const [activeId, setActiveId] = useState<string>('');

  // Skip h1: page heading is already rendered as the page title above the body.
  const tableOfContents = useMemo(() => rawToc.filter((item) => (item.level || 1) > 1), [rawToc]);

  useEffect(() => {
    const headingElements = tableOfContents
      .map((item) => {
        const id = item.href.replace('#', '');
        return document.getElementById(id);
      })
      .filter(Boolean);

    if (headingElements.length === 0) {
      return;
    }

    // The lowest heading that has already scrolled past the header, i.e. the section being read.
    const lastHeadingAboveFold = () =>
      headingElements
        .map((el) => ({ id: el!.id, top: el!.getBoundingClientRect().top }))
        .filter((heading) => heading.top < 75)
        .toSorted((a, b) => b.top - a.top)[0];

    const setInitialActiveHeading = () => {
      const scrollTop = window.pageYOffset || document.documentElement.scrollTop;
      if (scrollTop < 100) {
        setActiveId(headingElements[0]!.id);
        return;
      }
      setActiveId(lastHeadingAboveFold()?.id ?? headingElements[0]!.id);
    };

    const rafId = requestAnimationFrame(setInitialActiveHeading);

    const observer = new IntersectionObserver(
      (entries) => {
        const visibleHeadings = entries
          .filter((entry) => entry.isIntersecting)
          .toSorted((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);

        if (visibleHeadings.length > 0) {
          setActiveId(visibleHeadings[0].target.id);
          return;
        }
        const above = lastHeadingAboveFold();
        if (above) setActiveId(above.id);
      },
      {
        rootMargin: '-75px 0% -80% 0%',
        threshold: 0
      }
    );

    headingElements.forEach((element) => {
      if (element) observer.observe(element);
    });

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [tableOfContents]);

  const minLevel = useMemo(() => Math.min(...tableOfContents.map((item) => item.level || 1)), [tableOfContents]);

  // A straight rail with a teal marker on the active entry. Entries wrap to a second line, so the marker takes its place
  // and height from the active link itself.
  const listRef = useRef<HTMLUListElement>(null);
  const [marker, setMarker] = useState<{ top: number; height: number }>();
  useLayoutEffect(() => {
    const link = listRef.current?.querySelector<HTMLElement>('a[aria-current="location"]');
    setMarker(link ? { top: link.offsetTop, height: link.offsetHeight } : undefined);
  }, [activeId, tableOfContents]);

  // DocsLayout renders this only for pages with h2 headings.
  if (tableOfContents.length === 0) return null;

  return (
    <nav className="docs-toc" aria-label="On this page">
      <p className="docs-toc__label">On this page</p>
      <div className="docs-toc__rail">
        {marker && (
          <span
            className="docs-toc__marker"
            aria-hidden
            style={{ transform: `translateY(${marker.top}px)`, height: marker.height }}
          />
        )}
        <ul ref={listRef} className="m-0 p-0">
          {tableOfContents.map((item) => {
            const isActive = activeId === item.href.replace('#', '');
            return (
              <li key={item.href} className="list-none">
                <a
                  href={item.href}
                  aria-current={isActive ? 'location' : undefined}
                  className={clsx(
                    'docs-toc__link cursor-pointer no-underline transition-[color] duration-[120ms] hover:text-[var(--brand-text)]',
                    isActive ? 'text-[var(--brand-text)]' : 'text-fc-light'
                  )}
                  style={{ paddingLeft: 14 + ((item.level || 1) - minLevel) * INDENT_PX }}
                >
                  {item.text}
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
