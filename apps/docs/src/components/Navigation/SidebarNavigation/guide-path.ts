import type { NavItem } from './navigation-data';

// Sits 8px left of the row (rows start at `ROW_OUTER_MARGIN_X + depth * DEPTH_STEP` in ContentTreeNode), so the active
// row's tape never touches the rail.
const GUIDE_X_BASE = 15;
const GUIDE_INDENT_STEP = 15;
/** How far above and below the middle of two rows the rail starts and ends its bend. */
const BEND = 12;
/** Straight pieces a bend is measured in, for the rail's length. */
const BEND_SAMPLES = 12;

type FlatGuideItem = { depth: number };

export const flattenVisibleItems = (
  items: NavItem[],
  depth: number,
  expandedItems: Record<string, boolean>
): FlatGuideItem[] => {
  const out: FlatGuideItem[] = [];
  for (const item of items) {
    out.push({ depth });
    if (item.children.length > 0 && (expandedItems[item.key] ?? false)) {
      out.push(...flattenVisibleItems(item.children, depth + 1, expandedItems));
    }
  }
  return out;
};

/**
 * The rail beside a nested list, in the sidebar and in "On this page": straight beside rows of one level, and a smooth
 * bend halfway between two rows whose levels differ. Each entry is `{ depth, centerY }`: the depth sets the rail's x,
 * the measured centre its y. It starts at the list's top and ends at its bottom, never in the middle of a row.
 *
 * `lengthAt` gives the distance travelled along the rail at a height, which is what a piece of the same path moved with
 * `stroke-dasharray` needs to follow the bends.
 */
export const buildGuidePath = (
  flat: { depth: number; centerY: number }[],
  totalHeight: number,
  { xBase = GUIDE_X_BASE, step = GUIDE_INDENT_STEP }: { xBase?: number; step?: number } = {}
) => {
  if (flat.length === 0) return null;

  const minDepth = Math.min(...flat.map((f) => f.depth));
  const maxDepth = Math.max(...flat.map((f) => f.depth));
  const points = flat.map((it) => ({ x: xBase + (it.depth - minDepth) * step, y: it.centerY }));

  let d = `M ${points[0].x} 0`;
  let length = 0;
  const marks = [{ y: 0, length }];
  let at = { x: points[0].x, y: 0 };
  const measureTo = (x: number, y: number) => {
    length += Math.hypot(x - at.x, y - at.y);
    at = { x, y };
    marks.push({ y, length });
  };
  const lineTo = (x: number, y: number) => {
    d += ` L ${x} ${y}`;
    measureTo(x, y);
  };

  for (let index = 1; index < points.length; index += 1) {
    const { x } = at;
    const next = points[index];
    if (next.x === x) continue;
    const middle = (points[index - 1].y + next.y) / 2;
    lineTo(x, middle - BEND);
    d += ` C ${x} ${middle}, ${next.x} ${middle}, ${next.x} ${middle + BEND}`;
    // The curve's points, from its Bézier with both control points at the middle height.
    for (let sample = 1; sample <= BEND_SAMPLES; sample += 1) {
      const t = sample / BEND_SAMPLES;
      const rest = 1 - t;
      measureTo(x + (next.x - x) * t ** 2 * (3 * rest + t), middle + BEND * (t ** 3 - rest ** 3));
    }
  }
  lineTo(at.x, totalHeight);

  const lengthAt = (y: number) => {
    const next = marks.findIndex((mark) => mark.y >= y);
    if (next === 0) return 0;
    if (next < 0) return length;
    const [from, to] = [marks[next - 1], marks[next]];
    return from.length + ((to.length - from.length) * (y - from.y)) / (to.y - from.y || 1);
  };

  return { d, width: xBase + (maxDepth - minDepth) * step + 4, height: totalHeight, lengthAt };
};
