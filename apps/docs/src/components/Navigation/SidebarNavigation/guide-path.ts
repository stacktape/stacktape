import type { NavItem } from './navigation-data';

// Sits 8px left of the row (rows start at `ROW_OUTER_MARGIN_X(8) + depth*DEPTH_STEP(12)`), so the
// active row's tape never touches the rail.
const GUIDE_X_BASE = 12;
const GUIDE_INDENT_STEP = 12;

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

// Builds the guide path from a flat list of items paired with their measured y-centers. Each entry
// is `{ depth, centerY }`; depth determines x, centerY anchors the path to the actual row in the
// DOM. Straight vertical segments between same-depth items and a square step at the midpoint
// between rows when the depth changes, so the rail keeps the brand's square corners. Extends up to y=0 and down
// past the last row so the line never starts or ends mid-row.
// The table of contents draws the same rail along its headings, with its own left edge (`xBase`).
export const buildGuidePath = (
  flat: { depth: number; centerY: number }[],
  totalHeight: number,
  { xBase = GUIDE_X_BASE, step = GUIDE_INDENT_STEP }: { xBase?: number; step?: number } = {}
) => {
  if (flat.length === 0) return null;

  const minDepth = Math.min(...flat.map((f) => f.depth));
  const maxDepth = Math.max(...flat.map((f) => f.depth));
  const depthToX = (d: number) => xBase + (d - minDepth) * step;

  const pts = flat.map((it) => ({ x: depthToX(it.depth), y: it.centerY }));

  let d = `M ${pts[0].x} 0 L ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const cur = pts[i];
    const next = pts[i + 1];
    if (next.x === cur.x) {
      d += ` L ${next.x} ${next.y}`;
    } else {
      const midY = (cur.y + next.y) / 2;
      d += ` L ${cur.x} ${midY} L ${next.x} ${midY} L ${next.x} ${next.y}`;
    }
  }
  d += ` L ${pts[pts.length - 1].x} ${totalHeight}`;

  return {
    d,
    width: depthToX(maxDepth) + 4,
    height: totalHeight
  };
};
