import { getSolidReach } from '@stacktape/ui-react/isometric-diagram/resource-solid';
import { textWidth } from './measure';
import type { Link, Node, Zone } from './types';

/* How big the pieces of an architecture drawing are, for both of its layouts and for the drawing itself. */

export type Direction = 'right' | 'down';
export type Box = { x: number; y: number; width: number; height: number };
/** `nameX` is where a zone's name starts, beside the links that run into the zone; `short` leaves its note out. */
export type ZoneBox = Box & { depth: number; nameX?: number; short?: boolean };
export type PlacedLink = { link: Link; path: string; label?: Box };
export type Layout = {
  width: number;
  height: number;
  nodes: Map<string, Box>;
  zones: Map<string, ZoneBox>;
  links: PlacedLink[];
  /** Zones whose names lie on a link because their upper edge has no free stretch. */
  hiddenNames?: string[];
};

/** How a resource is drawn: its solid over its name (`stand`), or beside it (`row`, for a phone). */
export type NodeShape = 'stand' | 'small' | 'row';

/** A solid's drawn size, and where its body's middle is from the top of its box. */
export const SOLID = {
  stand: { width: 92, height: 85, middle: 50 },
  small: { width: 72, height: 66, middle: 39 },
  row: { width: 68, height: 63, middle: 37 }
};
const NAME = { size: 13.5, line: 19 };
const DETAIL = { size: 12, line: 16 };
const ROW_GAP = 10;
/** Between a solid and the links that meet it. */
const LINK_GAP = 5;
/** How far under the other links an answer (`back`) meets a resource, so the two never look like one line. */
export const BACK = { stand: 19, small: 19, row: 12 };
/** A step's number before a link's label. */
export const STEP = 20;
export const LABEL = { size: 12, height: 20, pad: 7 };
/** How far from its middle a resource's links start: its body, and a little air. */
export const reachOf = (node: Node, shape: NodeShape) =>
  getSolidReach(node.type, { group: node.group ?? false }) * SOLID[shape].width + LINK_GAP;

export type LayoutInput = {
  nodes: Node[];
  zones: Zone[];
  links: Link[];
  direction: Direction;
  shape: NodeShape;
  /** The width the drawing may take, in CSS pixels. */
  room: number;
  /** Smallest gap between rows (or between columns, when the drawing runs down). */
  spread?: number;
  /** Room on both sides of a bend between two columns; `layout.ts` chooses it. */
  edgeRoom?: number;
};

const linesOf = (text?: string) => (text ? text.split('\n') : []);

export const sizeOf = (node: Node, shape: NodeShape) => {
  const lines = linesOf(node.detail);
  const text = Math.max(
    textWidth(node.name, NAME.size, node.mono ? 'mono' : 'bold'),
    ...lines.map((line) => textWidth(line, DETAIL.size, 'normal'))
  );
  const textHeight = NAME.line + lines.length * DETAIL.line;
  const solid = SOLID[shape];
  if (shape === 'row')
    return { width: solid.width + ROW_GAP + Math.ceil(text), height: Math.max(solid.height, textHeight) };
  return { width: Math.ceil(Math.max(reachOf(node, shape) * 2, text)), height: solid.height + textHeight };
};
