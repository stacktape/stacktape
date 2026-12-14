import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { buildGuidePath } from '@/components/Navigation/SidebarNavigation/guide-path';
import type { TableOfContentsItem } from '@/utils/docs-data';

/** The rail of a top-level heading, its step inwards per level, and the room between a heading's rail and its text. */
const RAIL_X = 0.5;
const LEVEL_STEP = 12;
const TEXT_GAP = 13;

type Row = { top: number; height: number; center: number };

/**
 * The headings of the page, on a rail like the sidebar's: it steps in under an h3 and back out at the next h2, and a
 * teal mark on it shows the section being read. Every heading reads in full, over as many lines as it needs.
 */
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

    // The section being read: the lowest heading above a line a fifth of the way down the window. Measured on scroll,
    // one frame at a time, so a fast scroll or a jump still lands on the right entry.
    let frame = 0;
    const update = () => {
      frame = 0;
      const line = Math.max(80, window.innerHeight * 0.2);
      let active = headingElements[0]!.id;
      for (const element of headingElements) {
        if (element!.getBoundingClientRect().top > line) break;
        active = element!.id;
      }
      setActiveId(active);
    };
    frame = requestAnimationFrame(update);
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [tableOfContents]);

  // How many levels each entry sits below the page's top headings.
  const depths = useMemo(() => {
    const levels = tableOfContents.map((item) => item.level || 1);
    const minLevel = Math.min(...levels);
    return levels.map((level) => level - minLevel);
  }, [tableOfContents]);

  // Where each entry is, measured once laid out and again when the column's width rewraps them.
  const listRef = useRef<HTMLUListElement>(null);
  const [rows, setRows] = useState<{ rows: Row[]; height: number }>();
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const items = [...list.children] as HTMLElement[];
      setRows({
        rows: items.map((item) => ({
          top: item.offsetTop,
          height: item.offsetHeight,
          center: item.offsetTop + item.offsetHeight / 2
        })),
        height: list.offsetHeight
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [tableOfContents]);

  const guide = useMemo(
    () =>
      rows && rows.rows.length === depths.length
        ? buildGuidePath(
            depths.map((depth, index) => ({ depth, centerY: rows.rows[index].center })),
            rows.height,
            { xBase: RAIL_X, step: LEVEL_STEP }
          )
        : null,
    [rows, depths]
  );

  const activeIndex = tableOfContents.findIndex((item) => item.href === `#${activeId}`);
  const activeRow = activeIndex >= 0 ? rows?.rows[activeIndex] : undefined;

  // DocsLayout renders this only for pages with h2 headings.
  if (tableOfContents.length === 0) return null;

  return (
    <nav className="docs-toc" aria-label="On this page">
      <p className="docs-toc__label">On this page</p>
      <div className="docs-toc__rail">
        {guide && (
          <svg aria-hidden className="docs-toc__line" width={guide.width} height={guide.height}>
            <path d={guide.d} />
          </svg>
        )}
        {activeRow && (
          <span
            aria-hidden
            className="docs-toc__marker"
            style={{
              transform: `translate(${RAIL_X + depths[activeIndex] * LEVEL_STEP - 1}px, ${activeRow.top}px)`,
              height: activeRow.height
            }}
          />
        )}
        <ul ref={listRef}>
          {tableOfContents.map((item, index) => {
            const isActive = activeId === item.href.replace('#', '');
            return (
              <li key={item.href}>
                <a
                  href={item.href}
                  aria-current={isActive ? 'location' : undefined}
                  className={clsx('docs-toc__link', isActive && 'is-active')}
                  style={{ paddingInlineStart: RAIL_X + depths[index] * LEVEL_STEP + TEXT_GAP }}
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
