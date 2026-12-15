import type { CSSProperties } from 'react';
import type { IsoNode, IsoNodeShape } from './scene.js';
import { getNodeAppearance } from './node-appearance.js';
import { NodeShape } from './node-shapes.js';

/**
 * One resource as the isometric diagram draws it, on its own: the blue cylinder of a database, the orange slab of a
 * function, the violet gate of an API. For pictures that lay resources out flat, such as the documentation's
 * architecture drawings, so a resource is the same object there as in the diagram of the Console and the init wizard.
 *
 * Every solid is drawn at one scale on one floor line, so solids of the same `size` stand level beside each other.
 * `size` is the width of the drawing's box; its height follows.
 */
export type ResourceSolidProps = {
  /** A Stacktape resource type, or one of what stands around a stack: `user`, `internet`, `computer`, `api`. */
  resourceType: string;
  size: number;
  /** Unique on the page: it scopes the drawing's gradients and shadow. */
  id: string;
  /** Copies that run: a container service shows one cube for each, a database its writer and readers. */
  replicas?: { min: number; max: number } | undefined;
  /** A role group: several functions or batch jobs as one deck of slabs. */
  group?: boolean | undefined;
  className?: string | undefined;
  style?: CSSProperties | undefined;
};

/** What a picture needs beside a stack's own resources, in the diagram's neutral grey. */
const AROUND_A_STACK: Record<string, Pick<IsoNode, 'shape' | 'glyph' | 'category'>> = {
  internet: { shape: 'cdn', category: 'neutral' },
  computer: { shape: 'tool', glyph: 'browser', category: 'neutral' },
  code: { shape: 'tool', glyph: 'code', category: 'neutral' },
  api: { shape: 'api', category: 'neutral' }
};

const appearanceOf = (resourceType: string, group: boolean) =>
  AROUND_A_STACK[resourceType] ?? getNodeAppearance(resourceType, { group });

/** How far each body reaches from its middle to either side, in the drawing's units; 35 where a shape is not listed. */
const REACH: Partial<Record<IsoNodeShape, number>> = {
  container: 50,
  api: 42,
  queue: 42,
  stream: 46,
  'key-value': 34,
  'load-balancer': 45,
  batch: 38,
  bucket: 31,
  database: 28,
  cache: 26,
  search: 27,
  topic: 28,
  cdn: 28,
  schedule: 23,
  user: 22,
  server: 29,
  firewall: 30,
  workflow: 40,
  filesystem: 40
};

/** How far a resource's body reaches from its middle to either side, as a share of the drawing's width. */
export const getSolidReach = (resourceType: string, { group = false }: { group?: boolean } = {}) =>
  (REACH[appearanceOf(resourceType, group).shape] ?? 35) / BOX.width;

/** The drawing's box around a node at tile (0, 0): the widest footprint, the tallest body and its shadow. */
const BOX = { x: -50, y: -60, width: 100, height: 92 };

export function ResourceSolid({
  resourceType,
  size,
  id: name,
  replicas,
  group = false,
  className,
  style
}: ResourceSolidProps) {
  // `url(#id)` does not take spaces or dots, and callers often build the ID from a resource's name.
  const id = name.replace(/[^\w-]/g, '-');
  const { shape, glyph, category } = appearanceOf(resourceType, group);
  const node: IsoNode = { id, label: '', tile: { x: 0, y: 0 }, shape, glyph, category, replicas, connections: [] };
  const shadowFilterId = `${id}-shadow`;
  return (
    <svg
      aria-hidden="true"
      className={className}
      data-solid={shape}
      height={Math.round((size * BOX.height) / BOX.width)}
      overflow="visible"
      style={style}
      viewBox={`${BOX.x} ${BOX.y} ${BOX.width} ${BOX.height}`}
      width={size}
    >
      <filter id={shadowFilterId} height="180%" width="180%" x="-40%" y="-40%">
        <feGaussianBlur stdDeviation="5" />
      </filter>
      <NodeShape idBase={id} node={node} shadowFilterId={shadowFilterId} />
    </svg>
  );
}
