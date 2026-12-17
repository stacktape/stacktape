import { textWidth } from './measure';
import { BACK, type Box, LABEL, type Layout, type LayoutInput, reachOf, sizeOf, SOLID, STEP } from './shape';
import type { Link, Node, Zone } from './types';

/*
 * The drawing of last resort for a phone: every resource in one column, in the order of the traffic, with the links in
 * lanes along the left edge, as a commit graph draws its branches. It fits whatever the layered layout cannot, such as
 * five triggers of one function side by side.
 */
const PAD = 8;
const LANE = 13;
const HEADER = 34;
const BETWEEN = 10;
const BEND = 6;

type Item = { node: Node } | { zone: Zone; items: Item[] };

/** How many links lead to each resource, at most: its place in the traffic. */
const depthsOf = (nodes: Node[], links: Link[]) => {
  const depths = new Map(nodes.map(({ id }) => [id, 0]));
  for (let pass = 0; pass < nodes.length; pass += 1) {
    for (const { from, to, back } of links) {
      const [start, end] = back ? [to, from] : [from, to];
      depths.set(end, Math.min(nodes.length, Math.max(depths.get(end) ?? 0, (depths.get(start) ?? 0) + 1)));
    }
  }
  return depths;
};

/** More things than this beside each other stay in the order of their depth: trying every order would take too long. */
const ORDERED = 6;

const idsOf = (item: Item): string[] => ('node' in item ? [item.node.id] : item.items.flatMap(idsOf));

const ordersOf = <T>(items: T[]): T[][] =>
  items.length < 2
    ? [items]
    : items.flatMap((item, index) => ordersOf(items.toSpliced(index, 1)).map((rest) => [item].concat(rest)));

/**
 * Puts things that stand beside each other, resources and zones, in the order with the fewest links that run up, and of
 * those the one with the shortest links. Between equals, the order they were given in.
 */
const inOrderOfLinks = (items: Item[], links: Link[]): Item[] => {
  if (items.length > ORDERED) return items;
  const holder = new Map(items.flatMap((item) => idsOf(item).map((id) => [id, item])));
  const between = links.flatMap(({ from, to, back }) => {
    const [start, end] = back ? [holder.get(to), holder.get(from)] : [holder.get(from), holder.get(to)];
    return start && end && start !== end ? [[start, end]] : [];
  });
  const costOf = (order: Item[]) =>
    between.reduce((sum, [start, end]) => {
      const rows = order.indexOf(end) - order.indexOf(start);
      return sum + Math.abs(rows) + (rows < 0 ? 100 : 0);
    }, 0);
  return ordersOf(items)
    .map((order) => ({ order, cost: costOf(order) }))
    .reduce((best, next) => (next.cost < best.cost ? next : best)).order;
};

/** Links that share an end and look the same run in one lane: many triggers of one function, one queue of two tables. */
const laneKeys = (links: Link[]) => {
  const into = (id: string) => links.filter(({ to, back }) => to === id && !back).length;
  return links.map(({ from, to, tone, dashed, back }) =>
    back ? `back-${from}-${to}` : `${into(to) > 1 ? `to-${to}` : `from-${from}`}-${tone}-${dashed}`
  );
};

/** How many zones stand inside each other, at most. */
const nesting = (items: Item[]): number =>
  Math.max(0, ...items.map((item) => ('node' in item ? 0 : 1 + nesting(item.items))));

const labelSize = ({ label, step }: Link) =>
  (label ? Math.ceil(textWidth(label, LABEL.size, 'normal')) + LABEL.pad * 2 : 0) + (step ? STEP : 0);

export const layoutRail = ({ nodes, zones, links }: LayoutInput): Layout => {
  const depths = depthsOf(nodes, links);
  const depthOf = (item: Item): number =>
    'node' in item ? depths.get(item.node.id)! : Math.min(...item.items.map(depthOf));
  const itemsOf = (parent?: string): Item[] =>
    inOrderOfLinks(
      [
        ...nodes.filter((node) => node.in === parent).map((node) => ({ node })),
        ...zones.filter((zone) => zone.in === parent).map((zone) => ({ zone, items: itemsOf(zone.id) }))
      ].toSorted((a, b) => depthOf(a) - depthOf(b)),
      links
    );

  const order: string[] = [];
  const collect = (inside: Item[]) => {
    for (const item of inside) {
      if ('node' in item) order.push(item.node.id);
      else collect(item.items);
    }
  };
  const items = itemsOf();
  collect(items);

  // One lane per group of links, the shortest nearest to the resources; groups that do not overlap share a lane.
  const keys = laneKeys(links);
  const groups = [...new Set(keys)]
    .map((key) => {
      const rows = links
        .filter((_, index) => keys[index] === key)
        .flatMap(({ from, to }) => [order.indexOf(from), order.indexOf(to)]);
      return { key, from: Math.min(...rows), to: Math.max(...rows), lane: 0 };
    })
    .toSorted((a, b) => a.to - a.from - (b.to - b.from));
  for (const [index, group] of groups.entries()) {
    const taken = groups.slice(0, index).filter((other) => other.from <= group.to && group.from <= other.to);
    while (taken.some(({ lane }) => lane === group.lane)) group.lane += 1;
  }
  const lanes = Math.max(0, ...groups.map(({ lane }) => lane + 1));
  const depth = nesting(items);
  const solidX = depth * PAD + lanes * LANE + 2;

  const layout: Layout = { width: 0, height: 0, nodes: new Map(), zones: new Map(), links: [] };
  const labelled = links.filter((link) => link.label || link.step);
  const labels = new Map<Link, Box>();
  const textX = solidX + SOLID.row.width + 10;
  let width = 0;

  const place = (inside: Item[], top: number, level: number): number => {
    let y = top;
    for (const [index, item] of inside.entries()) {
      if (index) y += BETWEEN;
      if ('node' in item) {
        const size = sizeOf(item.node, 'row');
        let x = textX;
        const chips = labelled.filter(({ to }) => to === item.node.id);
        for (const chip of chips) {
          labels.set(chip, { x, y, width: labelSize(chip), height: LABEL.height });
          x += labelSize(chip) + 6;
        }
        if (chips.length) y += LABEL.height;
        layout.nodes.set(item.node.id, { x: solidX, y, ...size });
        width = Math.max(width, solidX + size.width + depth * PAD, x + depth * PAD);
        y += size.height;
      } else {
        const bottom = place(item.items, y + HEADER, level + 1) + PAD;
        layout.zones.set(item.zone.id, {
          x: level * PAD,
          y,
          width: 0,
          height: bottom - y,
          depth: level,
          nameX: solidX - 4
        });
        width = Math.max(width, solidX + textWidth(item.zone.name, 12.5, 'bold') + 40 + depth * PAD);
        y = bottom;
      }
    }
    return y;
  };
  layout.height = place(items, 0, 0);
  layout.width = Math.ceil(width);
  for (const [id, zone] of layout.zones) {
    zone.width = layout.width - zone.x * 2;
    const { name, note = '' } = zones.find((one) => one.id === id)!;
    zone.short = solidX + textWidth(`${name}  ${note}`, 12.5, 'bold') + 40 + depth * PAD > layout.width;
  }

  const middleOf = (id: string) => {
    const box = layout.nodes.get(id)!;
    const node = nodes.find((one) => one.id === id)!;
    const { width: solid, height, middle } = SOLID.row;
    return { x: box.x + solid / 2 - reachOf(node, 'row'), y: box.y + (box.height - height) / 2 + middle };
  };
  layout.links = links.map((link, index) => {
    const lane = groups.find(({ key }) => key === keys[index])!.lane;
    const down = link.back ? BACK.row : 0;
    const [from, to] = [middleOf(link.from), middleOf(link.to)].map(({ x, y }) => ({ x, y: y + down }));
    const x = solidX - 4 - (lane + 1) * LANE + LANE / 2;
    const turn = to.y > from.y ? BEND : -BEND;
    const path = `M ${from.x} ${from.y} L ${x + BEND} ${from.y} Q ${x} ${from.y} ${x} ${from.y + turn} L ${x} ${to.y - turn} Q ${x} ${to.y} ${x + BEND} ${to.y} L ${to.x} ${to.y}`;
    return { link, path, label: labels.get(link) };
  });
  return layout;
};
