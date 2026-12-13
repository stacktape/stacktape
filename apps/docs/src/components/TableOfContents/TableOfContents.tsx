import { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import type { TableOfContentsItem } from '@/utils/docs-data';

const ROW_HEIGHT = 26;
const INDENT_PX = 12;
const PATH_X_OFFSET = 8;
const TRANSITION_ZONE = 8;
const TEXT_GAP = 14;
const SNAKE_LENGTH = 18;

const sampleBezierLength = (
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number },
  samples = 16
) => {
  let total = 0;
  let prev = p0;
  for (let i = 1; i <= samples; i++) {
    const t = i / samples;
    const t1 = 1 - t;
    const x = t1 * t1 * t1 * p0.x + 3 * t1 * t1 * t * p1.x + 3 * t1 * t * t * p2.x + t * t * t * p3.x;
    const y = t1 * t1 * t1 * p0.y + 3 * t1 * t1 * t * p1.y + 3 * t1 * t * t * p2.y + t * t * t * p3.y;
    total += Math.hypot(x - prev.x, y - prev.y);
    prev = { x, y };
  }
  return total;
};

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

  const { pathD, svgWidth, svgHeight, minLevel, cumLen } = useMemo(() => {
    if (tableOfContents.length === 0) {
      return {
        points: [] as { x: number; y: number }[],
        pathD: '',
        svgWidth: 0,
        svgHeight: 0,
        minLevel: 1,
        cumLen: [] as number[]
      };
    }

    const minLvl = Math.min(...tableOfContents.map((i) => i.level || 1));
    const maxLvl = Math.max(...tableOfContents.map((i) => i.level || 1));
    const pts = tableOfContents.map((item, i) => ({
      x: PATH_X_OFFSET + ((item.level || 0) - minLvl) * INDENT_PX,
      y: i * ROW_HEIGHT + ROW_HEIGHT / 2
    }));

    // Build path AND track cumulative length at each item's center, so we can position the
    // active "snake" along the path with stroke-dashoffset (which animates along the curve).
    let d = `M ${pts[0].x} 0`;
    let len = pts[0].y; // M -> first L (down to first item center)
    d += ` L ${pts[0].x} ${pts[0].y}`;
    const lengths: number[] = [len];

    for (let i = 0; i < pts.length - 1; i++) {
      const cur = pts[i];
      const next = pts[i + 1];

      if (next.x === cur.x) {
        d += ` L ${next.x} ${next.y}`;
        len += next.y - cur.y;
      } else {
        const midY = (cur.y + next.y) / 2;
        d += ` L ${cur.x} ${midY - TRANSITION_ZONE}`;
        len += midY - TRANSITION_ZONE - cur.y;

        const c0 = { x: cur.x, y: midY - TRANSITION_ZONE };
        const c1 = { x: cur.x, y: midY };
        const c2 = { x: next.x, y: midY };
        const c3 = { x: next.x, y: midY + TRANSITION_ZONE };
        d += ` C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${c3.x} ${c3.y}`;
        len += sampleBezierLength(c0, c1, c2, c3);

        d += ` L ${next.x} ${next.y}`;
        len += next.y - (midY + TRANSITION_ZONE);
      }
      lengths.push(len);
    }

    // Tail: extend path past last item to the bottom of the row band.
    d += ` L ${pts[pts.length - 1].x} ${pts.length * ROW_HEIGHT}`;

    return {
      points: pts,
      pathD: d,
      svgWidth: PATH_X_OFFSET + (maxLvl - minLvl) * INDENT_PX + 4,
      svgHeight: pts.length * ROW_HEIGHT,
      minLevel: minLvl,
      cumLen: lengths
    };
  }, [tableOfContents]);

  const activeIdx = tableOfContents.findIndex((item) => activeId === item.href.replace('#', ''));
  const hasActive = activeIdx >= 0 && cumLen[activeIdx] !== undefined;
  const activeLen = hasActive ? cumLen[activeIdx] : 0;

  // An empty column keeps the reading column where it is on every other page.
  if (tableOfContents.length === 0) {
    return <div className="docs-toc" aria-hidden />;
  }

  return (
    <nav className="docs-toc" aria-label="On this page">
      <p className="docs-toc__label">On this page</p>
      <div className="relative">
        <svg width={svgWidth} height={svgHeight} className="pointer-events-none absolute left-0 top-0 overflow-visible">
          {/* The "rail" — full curve in a muted color. */}
          <path d={pathD} style={{ stroke: 'var(--docs-line)' }} strokeWidth={1} fill="none" />
          {/* The "snake" — same path, but stroked with a fixed-length dash positioned via
              stroke-dashoffset. Transitioning the offset moves the visible segment along the
              curve, so the highlight follows every bend in the rail rather than cutting
              diagonally between positions. */}
          {hasActive && (
            <path
              d={pathD}
              style={{ stroke: 'var(--brand-teal)' }}
              strokeWidth={2}
              fill="none"
              strokeDasharray={`${SNAKE_LENGTH} 99999`}
              strokeDashoffset={SNAKE_LENGTH / 2 - activeLen}
              className="[transition:stroke-dashoffset_240ms_ease-out] motion-reduce:[transition:none]"
            />
          )}
        </svg>
        <ul className="m-0 p-0">
          {tableOfContents.map((item) => {
            const isActive = activeId === item.href.replace('#', '');
            const itemX = PATH_X_OFFSET + ((item.level || 0) - minLevel) * INDENT_PX;
            return (
              <li key={item.href} className="flex list-none items-center" style={{ height: ROW_HEIGHT }}>
                <a
                  href={item.href}
                  className={clsx(
                    'block w-full cursor-pointer truncate text-[13px] leading-[1.2] no-underline transition-[color] duration-[120ms] hover:text-[var(--brand-text)]',
                    isActive ? 'text-[var(--brand-text)]' : 'text-fc-light'
                  )}
                  style={{ paddingLeft: itemX + TEXT_GAP }}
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
