import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { buildGuidePath } from '@/components/Navigation/SidebarNavigation/guide-path';
import type { TableOfContentsItem } from '@/utils/docs-data';

/** The rail of a top-level heading, its step inwards per level, and the room between a heading's rail and its text. */
const RAIL_X = 1;
const LEVEL_STEP = 12;
const TEXT_GAP = 14;
/** The shortest the slider gets, in a section many windows long. */
const SHORTEST_SLIDER = 18;
/** How quickly the slider's two ends reach their place, in ms. The end ahead is quicker, so a jump stretches it. */
const LEADING_MS = 55;
const TRAILING_MS = 95;

type Row = { top: number; height: number };
type Range = { from: number; to: number };

/** The same place between `to[0]` and `to[last]` as `value` has between the ascending stops `from`. */
const project = (value: number, from: number[], to: number[]) => {
  if (value <= from[0]) return to[0];
  for (let index = 1; index < from.length; index += 1) {
    if (value < from[index]) {
      const share = (value - from[index - 1]) / (from[index] - from[index - 1]);
      return to[index - 1] + share * (to[index] - to[index - 1]);
    }
  }
  return to[to.length - 1];
};

/**
 * The headings of the page, on a rail like the sidebar's: it bends in under an h3 and back out at the next h2. A teal
 * slider on the rail stands for the window on the page: it covers the headings whose text is on the screen and runs
 * along the rail, through its bends, as the page scrolls. Every heading reads in full, over as many lines as it needs.
 */
export function TableOfContents({ tableOfContents: rawToc }: { tableOfContents: TableOfContentsItem[] }) {
  const [active, setActive] = useState({ reading: -1, first: -1, last: -1 });

  // Skip h1: page heading is already rendered as the page title above the body.
  const tableOfContents = useMemo(() => rawToc.filter((item) => (item.level || 1) > 1), [rawToc]);

  // How many levels each entry sits below the page's top headings.
  const depths = useMemo(() => {
    const levels = tableOfContents.map((item) => item.level || 1);
    const minLevel = Math.min(...levels);
    return levels.map((level) => level - minLevel);
  }, [tableOfContents]);

  // Where each entry is, measured once laid out and again when the column's width rewraps them.
  const navRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const sliderRef = useRef<SVGPathElement>(null);
  const [layout, setLayout] = useState<{ rows: Row[]; height: number }>();
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const items = [...list.children] as HTMLElement[];
      setLayout({
        rows: items.map((item) => ({ top: item.offsetTop, height: item.offsetHeight })),
        height: list.offsetHeight
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [tableOfContents]);

  const rail = useMemo(
    () =>
      layout && layout.rows.length === depths.length
        ? buildGuidePath(
            depths.map((depth, index) => ({
              depth,
              centerY: layout.rows[index].top + layout.rows[index].height / 2
            })),
            layout.height,
            { xBase: RAIL_X, step: LEVEL_STEP }
          )
        : null,
    [layout, depths]
  );

  // The slider follows the scroll position, not the active heading: a scroll moves it by as much of the list as it moved
  // of the page. It is drawn straight on the path, outside React, one frame at a time.
  useEffect(() => {
    const slider = sliderRef.current;
    const article = document.querySelector('#main-content > .mdx-content');
    if (!rail || !layout || !slider || !article) return;
    const headings = tableOfContents
      .map((item) => document.getElementById(item.href.slice(1)))
      .filter((element) => element !== null);
    if (headings.length !== layout.rows.length) return;

    const stops = [...layout.rows.map((row) => row.top), layout.height];
    const headerHeight = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let shown: Range | undefined;
    let frame = 0;
    let lastTime = 0;

    const place = (): Range => {
      const tops = headings.map((heading) => heading.getBoundingClientRect().top);
      const page = [...tops, article.getBoundingClientRect().bottom];
      const from = project(headerHeight, page, stops);
      const to = project(window.innerHeight, page, stops);
      // The heading being read: the lowest one above a line a fifth of the way down the window. At the page's end the
      // last headings never reach that line.
      const line = Math.max(headerHeight + 8, window.innerHeight * 0.2);
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      const reading = atEnd
        ? tops.findLastIndex((top) => top < window.innerHeight)
        : tops.findLastIndex((top) => top <= line);
      const first = layout.rows.findIndex((row) => row.top + row.height / 2 > from);
      const last = layout.rows.findLastIndex((row) => row.top + row.height / 2 < to);
      setActive((current) =>
        current.reading === Math.max(0, reading) && current.first === first && current.last === last
          ? current
          : { reading: Math.max(0, reading), first, last }
      );
      const short = Math.max(0, SHORTEST_SLIDER - (to - from)) / 2;
      const start = Math.min(Math.max(0, from - short), layout.height - SHORTEST_SLIDER);
      return { from: rail.lengthAt(start), to: rail.lengthAt(Math.max(to + short, start + SHORTEST_SLIDER)) };
    };

    const draw = (time: number) => {
      const target = place();
      const elapsed = Math.min(64, time - lastTime);
      lastTime = time;
      if (!shown || still.matches) shown = target;
      else {
        const down = target.from + target.to > shown.from + shown.to;
        const near = (from: number, to: number, ms: number) => {
          const next = to + (from - to) * Math.exp(-elapsed / ms);
          return Math.abs(next - to) < 0.25 ? to : next;
        };
        shown = {
          from: near(shown.from, target.from, down ? TRAILING_MS : LEADING_MS),
          to: near(shown.to, target.to, down ? LEADING_MS : TRAILING_MS)
        };
      }
      slider.style.strokeDasharray = `0 ${shown.from.toFixed(2)} ${(shown.to - shown.from).toFixed(2)} 99999`;
      const arrived = shown.from === target.from && shown.to === target.to;
      frame = arrived ? 0 : requestAnimationFrame(draw);
    };
    const schedule = () => {
      if (frame) return;
      lastTime = performance.now() - 16;
      frame = requestAnimationFrame(draw);
    };

    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    // An example switched to YAML, or a section opened, moves the headings below it without a scroll.
    const observer = new ResizeObserver(schedule);
    observer.observe(article);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer.disconnect();
    };
  }, [tableOfContents, rail, layout]);

  // A list taller than the window follows the page: the heading being read stays in its middle part.
  useEffect(() => {
    const nav = navRef.current;
    const row = listRef.current?.children[active.reading];
    if (!nav || !row || nav.scrollHeight <= nav.clientHeight) return;
    const box = nav.getBoundingClientRect();
    const { top } = row.getBoundingClientRect();
    if (top > box.top + box.height * 0.2 && top < box.top + box.height * 0.75) return;
    nav.scrollBy({ top: top - box.top - box.height * 0.4 });
  }, [active.reading]);

  // DocsLayout renders this only for pages with h2 headings.
  if (tableOfContents.length === 0) return null;

  return (
    <nav className="docs-toc" aria-label="On this page" ref={navRef}>
      <p className="docs-toc__label">On this page</p>
      <div className="docs-toc__rail">
        {rail && (
          <svg aria-hidden className="docs-toc__line" width={rail.width} height={rail.height}>
            <path d={rail.d} />
            <path className="docs-toc__slider" d={rail.d} ref={sliderRef} strokeDasharray="0 99999" />
          </svg>
        )}
        <ul ref={listRef}>
          {tableOfContents.map((item, index) => (
            <li key={item.href}>
              <a
                href={item.href}
                aria-current={index === active.reading ? 'location' : undefined}
                className={clsx(
                  'docs-toc__link',
                  index >= active.first && index <= active.last && 'is-visible',
                  index === active.reading && 'is-active'
                )}
                style={{ paddingInlineStart: RAIL_X + depths[index] * LEVEL_STEP + TEXT_GAP }}
              >
                {item.text}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
