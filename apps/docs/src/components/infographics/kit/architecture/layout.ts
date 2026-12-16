import type { ElkExtendedEdge, ElkNode, ElkPort, LayoutOptions } from 'elkjs/lib/elk-api.js';
import ELK from 'elkjs/lib/elk.bundled.js';
import { textWidth } from './measure';
import { layoutRail } from './rail';
import {
  BACK,
  type Box,
  LABEL,
  type Layout,
  type LayoutInput,
  type NodeShape,
  reachOf,
  sizeOf,
  SOLID,
  STEP
} from './shape';
import type { Link, Node, Zone } from './types';

/*
 * Places an architecture drawing: ELK's layered layout puts resources in columns along the traffic, keeps every zone
 * around its members and routes the links at right angles around everything else. It runs at build time only.
 *
 * The drawing has a fixed width (`room`), because its text must not scale. The gaps between columns grow until the
 * drawing fills that width; when it does not fit with the smallest gaps, the build fails and says so.
 */

const BEND = 7;
/** Room before and after a bend between two columns: a bend and an arrowhead. A full drawing makes do with less. */
const EDGE_ROOM = [18, 13, 8];

/** One port on each side, where the solid's body is, so links meet the object and not the box around its text. */
const portsOf = (node: Node, shape: NodeShape, size: { width: number; height: number }): ElkPort[] => {
  const solid = SOLID[shape];
  const middle = shape !== 'row' ? { x: size.width / 2, y: solid.middle } : { x: solid.width / 2, y: solid.middle };
  const reach = reachOf(node, shape);
  const port = (side: string, x: number, y: number, inset = 0, kind = ''): ElkPort => ({
    id: `${node.id}:${side}${kind}`,
    x,
    y,
    width: 0,
    height: 0,
    layoutOptions: { 'elk.port.side': side, 'elk.port.borderOffset': String(-inset) }
  });
  return [
    port('WEST', middle.x - reach, middle.y, middle.x - reach),
    port('EAST', middle.x + reach, middle.y, size.width - middle.x - reach),
    port('WEST', middle.x - reach, middle.y + BACK[shape], middle.x - reach, ':back'),
    port('EAST', middle.x + reach, middle.y + BACK[shape], size.width - middle.x - reach, ':back'),
    port('NORTH', middle.x, 0),
    port('SOUTH', middle.x, size.height)
  ];
};

const round = (value: number) => Math.round(value * 10) / 10;

const pathOf = (points: Array<{ x: number; y: number }>) => {
  const at = (point: { x: number; y: number }) => `${round(point.x)} ${round(point.y)}`;
  return points
    .map((point, index) => {
      if (index === 0) return `M ${at(point)}`;
      const before = points[index - 1];
      const after = points[index + 1];
      if (!after) return `L ${at(point)}`;
      const toward = (other: { x: number; y: number }) => {
        const length = Math.hypot(other.x - point.x, other.y - point.y) || 1;
        const reach = Math.min(BEND, length / 2);
        return {
          x: point.x + ((other.x - point.x) / length) * reach,
          y: point.y + ((other.y - point.y) / length) * reach
        };
      };
      return `L ${at(toward(before))} Q ${at(point)} ${at(toward(after))}`;
    })
    .join(' ');
};

const elk = new ELK();

const labelOf = ({ label, step }: Link) => {
  if (!label && !step) return [];
  const text = label ? Math.ceil(textWidth(label, LABEL.size, 'normal')) + LABEL.pad * 2 : 0;
  return [
    {
      // ELK leaves a label without text where it is, so a step alone needs one too.
      text: label ?? `${step}`,
      width: text + (step ? STEP : 0),
      height: LABEL.height,
      layoutOptions: { 'elk.edgeLabels.inline': 'true' }
    }
  ];
};

const ZONE_PAD = {
  stand: { top: 40, side: 12, bottom: 16 },
  small: { top: 34, side: 8, bottom: 12 },
  row: { top: 34, side: 10, bottom: 12 }
};

const linkId = ({ from, to, label }: Link) => `${from}>${to}>${label ?? ''}`;

const findBox = (graph: ElkNode, id: string, x = 0, y = 0): { x: number; y: number } | undefined => {
  for (const child of graph.children ?? []) {
    const at = { x: x + (child.x ?? 0), y: y + (child.y ?? 0) };
    const found = child.id === id ? at : findBox(child, id, at.x, at.y);
    if (found) return found;
  }
};

/**
 * Puts resources that stand in one column in the order they are written. ELK cannot do that inside a zone: it places
 * resources with the same links by where they are in its input. So this looks at where each place in the input went,
 * and hands ELK the resources in the order that comes out right.
 */
const inWrittenOrder = async (input: LayoutInput, gap: number): Promise<LayoutInput> => {
  const graph = await run(input, gap);
  const partners = (id: string) =>
    input.links
      .flatMap(({ from, to }) => (from === id ? [`>${to}`] : to === id ? [`<${from}`] : []))
      .toSorted()
      .join();
  const alike = Map.groupBy(input.nodes, (node) => `${node.in} ${partners(node.id)}`);
  const becomes = new Map<string, string>();
  for (const group of alike.values()) {
    const along = (node: Node) => {
      const at = findBox(graph, node.id)!;
      return input.direction === 'right' ? at.y : at.x;
    };
    const drawn = group.toSorted((a, b) => along(a) - along(b));
    drawn.forEach((node, place) => becomes.set(node.id, group[place].id));
  }
  const nodeOf = new Map(input.nodes.map((node) => [node.id, node]));
  const linkOf = new Map(input.links.map((link) => [`${link.from}>${link.to}`, link]));
  return {
    ...input,
    nodes: input.nodes.map(({ id }) => nodeOf.get(becomes.get(id)!)!),
    links: input.links.map(
      (link) => linkOf.get(`${becomes.get(link.from) ?? link.from}>${becomes.get(link.to) ?? link.to}`) ?? link
    )
  };
};

const meets = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const holds = (a: Box, b: Box) =>
  a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;

/**
 * Zones stacked in one column get one width, so their edges line up. A zone only grows into room that is empty.
 */
const alignZones = (layout: Layout, zones: Zone[]) => {
  const before = new Map(zones.map(({ id }) => [id, { ...layout.zones.get(id)! }]));
  for (const zone of zones) {
    const box = before.get(zone.id)!;
    const stacked = zones
      .filter((other) => other.in === zone.in && other.id !== zone.id)
      .map((other) => before.get(other.id)!)
      .filter((other) => other.x < box.x + box.width && box.x < other.x + other.width);
    if (stacked.length === 0) continue;
    const x = Math.min(box.x, ...stacked.map((other) => other.x));
    const right = Math.max(box.x + box.width, ...stacked.map((other) => other.x + other.width));
    const wider = { ...box, x, width: right - x };
    const others = [...layout.nodes.values(), ...before.values()].filter(
      (other) => !holds(box, other) && !holds(other, box)
    );
    if (!others.some((other) => meets(wider, other))) layout.zones.set(zone.id, wider);
  }
};

type Point = { x: number; y: number };

/** The room a zone's name takes in the zone's corner: its icon, its padding and its margin. */
const NAME_ROOM = {
  stand: { height: 36, around: 48 },
  small: { height: 31, around: 42 },
  row: { height: 31, around: 42 }
};
/** Air between a zone's name and a link beside it. */
const NAME_AIR = 5;

/**
 * Moves the name of a zone off the links that enter the zone from above: to the first free stretch of its upper edge.
 * The name loses its note before it gives up. Returns the zones whose names have no free place.
 */
const placeNames = (layout: Layout, zones: Zone[], routes: Point[][], shape: NodeShape) => {
  const room = NAME_ROOM[shape];
  const runs = [
    ...routes.flatMap((points) =>
      points.slice(1).map((point, index) => {
        const before = points[index];
        return {
          x: Math.min(point.x, before.x),
          y: Math.min(point.y, before.y),
          width: Math.abs(point.x - before.x),
          height: Math.abs(point.y - before.y)
        };
      })
    ),
    ...layout.links.flatMap(({ label }) => label ?? [])
  ];
  return zones.filter((zone) => {
    const box = layout.zones.get(zone.id)!;
    const taken = runs
      .filter((run) => run.y < box.y + room.height && run.y + run.height > box.y)
      .map((run) => ({ from: run.x - NAME_AIR, to: run.x + run.width + NAME_AIR }))
      .toSorted((a, b) => a.from - b.from);
    const right = box.x + box.width;
    for (const short of zone.note ? [false, true] : [false]) {
      const text = short || !zone.note ? zone.name : `${zone.name}  ${zone.note}`;
      const width = textWidth(text, 12.5, 'bold') + room.around;
      let x = box.x;
      for (const { from, to } of taken) if (from < x + width) x = Math.max(x, to);
      if (x + width <= right) {
        layout.zones.set(zone.id, { ...box, nameX: x, short });
        return false;
      }
    }
    return true;
  });
};

const run = async (
  { nodes, zones, links, direction, shape, spread = 22, edgeRoom = EDGE_ROOM[0] }: LayoutInput,
  gap: number
): Promise<ElkNode> => {
  const pad = ZONE_PAD[shape];
  // ELK reads the spacing of each zone from the zone itself.
  const spacing: LayoutOptions = {
    'elk.spacing.nodeNode': String(spread),
    'elk.spacing.edgeNode': '16',
    'elk.spacing.edgeEdge': '12',
    'elk.spacing.edgeLabel': '4',
    'elk.layered.spacing.nodeNodeBetweenLayers': String(gap),
    'elk.layered.spacing.edgeNodeBetweenLayers': String(Math.max(edgeRoom, Math.min(gap / 2, 24))),
    'elk.layered.spacing.edgeEdgeBetweenLayers': '12'
  };
  const common: LayoutOptions = {
    'elk.algorithm': 'layered',
    'elk.direction': direction === 'right' ? 'RIGHT' : 'DOWN',
    'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
    'elk.layered.nodePlacement.favorStraightEdges': 'true',
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    'elk.layered.mergeEdges': 'true',
    ...spacing,
    'elk.padding': '[top=0,left=0,bottom=0,right=0]'
  };
  const nameRoom = ({ name, note = '' }: Zone) =>
    Math.ceil(textWidth(`${name}  ${note}`, 12.5, 'bold')) + pad.side * 2 + 26;
  const childrenOf = (parent?: string): ElkNode[] => [
    ...nodes
      .filter((node) => node.in === parent)
      .map((node) => {
        const size = sizeOf(node, shape);
        return {
          id: node.id,
          width: size.width,
          height: size.height,
          ports: portsOf(node, shape, size),
          layoutOptions: { 'elk.portConstraints': 'FIXED_POS' }
        };
      }),
    ...zones
      .filter((zone) => zone.in === parent)
      .map((zone) => ({
        id: zone.id,
        children: childrenOf(zone.id),
        layoutOptions: {
          ...spacing,
          'elk.padding': `[top=${pad.top},left=${pad.side},bottom=${pad.bottom},right=${pad.side}]`,
          'elk.nodeSize.constraints': 'MINIMUM_SIZE',
          // ELK turns a drawing that runs down on its side, and this size with it.
          'elk.nodeSize.minimum': direction === 'right' ? `(${nameRoom(zone)},0)` : `(0,${nameRoom(zone)})`
        }
      }))
  ];
  const [out, into] = direction === 'right' ? ['EAST', 'WEST'] : ['SOUTH', 'NORTH'];
  const edges: ElkExtendedEdge[] = links.map((link) => {
    const [from, to] = link.back ? [link.to, link.from] : [link.from, link.to];
    const kind = link.back && direction === 'right' ? ':back' : '';
    return {
      id: linkId(link),
      sources: [`${from}:${out}${kind}`],
      targets: [`${to}:${into}${kind}`],
      labels: labelOf(link)
    };
  });
  return elk.layout({ id: 'root', layoutOptions: common, children: childrenOf(), edges });
};

export const layoutArchitecture = async (written: LayoutInput): Promise<Layout> => {
  const { room, links, zones } = written;
  const ids = new Set([...written.nodes, ...zones].map(({ id }) => id));
  for (const link of links)
    for (const end of [link.from, link.to])
      if (!ids.has(end)) throw new Error(`Architecture: a link names "${end}", which is not a node of the drawing`);
  for (const item of [...written.nodes, ...zones])
    if (item.in && !ids.has(item.in))
      throw new Error(`Architecture: "${item.id}" stands in "${item.in}", which is not a zone`);

  // The widest gaps that still fit: the drawing then uses the whole width instead of sitting small in its middle.
  let gap = written.direction === 'right' ? 8 : 20;
  const ordered = await inWrittenOrder(written, gap);
  let input = ordered;
  let graph = await run(input, gap);
  for (const edgeRoom of EDGE_ROOM.slice(1)) {
    if ((graph.width ?? 0) <= room) break;
    input = { ...ordered, edgeRoom };
    // oxlint-disable-next-line no-await-in-loop -- less room is only tried when more does not fit
    graph = await run(input, gap);
  }
  if ((graph.width ?? 0) > room)
    throw new Error(
      `Architecture (${input.nodes.map(({ name }) => name).join(', ')}): the drawing is ${Math.round(graph.width ?? 0)} px wide and has ${room} px of room. Use shorter names, fewer columns or direction="down".`
    );
  if (input.direction === 'right')
    for (let step = 128; step >= 2; step /= 2) {
      // oxlint-disable-next-line no-await-in-loop -- each width decides which one to try next
      const wider = await run(input, gap + step);
      if ((wider.width ?? 0) <= room) {
        gap += step;
        graph = wider;
      }
    }

  const layout: Layout = {
    width: graph.width ?? 0,
    height: graph.height ?? 0,
    nodes: new Map(),
    zones: new Map(),
    links: []
  };
  const offsets = new Map<string, { x: number; y: number }>([['root', { x: 0, y: 0 }]]);
  const zoneIds = new Set(zones.map(({ id }) => id));
  const visit = (parent: ElkNode, x: number, y: number, depth: number) => {
    for (const child of parent.children ?? []) {
      const box = { x: x + (child.x ?? 0), y: y + (child.y ?? 0), width: child.width ?? 0, height: child.height ?? 0 };
      offsets.set(child.id, box);
      if (zoneIds.has(child.id)) {
        layout.zones.set(child.id, { ...box, depth });
        visit(child, box.x, box.y, depth + 1);
      } else layout.nodes.set(child.id, box);
    }
  };
  visit(graph, 0, 0, 0);

  // ELK gives a link's points from the corner of the innermost zone that holds both of its ends.
  const routes: Point[][] = [];
  const placed = (graph.edges ?? []) as Array<ElkExtendedEdge & { container?: string }>;
  layout.links = links.map((link) => {
    const edge = placed.find(({ id }) => id === linkId(link));
    const section = edge?.sections?.[0];
    if (!edge || !section) throw new Error(`Architecture: no route from ${link.from} to ${link.to}`);
    const origin = offsets.get(edge.container ?? 'root') ?? { x: 0, y: 0 };
    const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map((point) => ({
      x: point.x + origin.x,
      y: point.y + origin.y
    }));
    if (link.back) points.reverse();
    routes.push(points);
    const label = edge.labels?.[0];
    return {
      link,
      path: pathOf(points),
      label: label
        ? {
            x: (label.x ?? 0) + origin.x,
            y: (label.y ?? 0) + origin.y,
            width: label.width ?? 0,
            height: label.height ?? 0
          }
        : undefined
    };
  });
  alignZones(layout, zones);
  layout.hiddenNames = placeNames(layout, zones, routes, input.shape).map(({ name }) => name);
  return layout;
};

/**
 * A phone's drawing runs down. Resources keep their names beside them where that fits, and under them otherwise; a
 * drawing too wide for either, or with a link across the name of a zone, becomes one column with its links in lanes at
 * the side.
 */
export const layoutForPhone = async (
  input: Omit<LayoutInput, 'direction' | 'shape' | 'room'> & { room?: number }
): Promise<Layout & { shape: NodeShape }> => {
  const phone = { ...input, direction: 'down', room: input.room ?? 306 } as const;
  for (const { shape, spread } of [
    { shape: 'row', spread: input.spread },
    { shape: 'small', spread: 12 }
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- the second shape is only tried when the first does not fit
    const graph = await run({ ...phone, shape, spread }, 20);
    if ((graph.width ?? 0) > phone.room) continue;
    // oxlint-disable-next-line no-await-in-loop -- as above
    const layout = await layoutArchitecture({ ...phone, shape, spread });
    if (!layout.hiddenNames?.length) return { ...layout, shape };
  }
  const rail = layoutRail({ ...phone, shape: 'row' });
  if (rail.width > phone.room)
    throw new Error(
      `Architecture: on a phone the drawing is ${rail.width} px wide and has ${phone.room} px. Shorten the longest name or detail.`
    );
  return { ...rail, shape: 'row' };
};
