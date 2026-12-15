import { ResourceSolid } from '@stacktape/ui-react/isometric-diagram/resource-solid';
import type { AwsZone } from '@stacktape/ui-react/resource-icon/aws-zone-icon';
import { AwsZoneIcon } from '@stacktape/ui-react/resource-icon/aws-zone-icon';
import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { type Box, type Layout, type NodeShape, type PlacedLink, type ZoneBox as ZoneLayout, SOLID } from './shape';
import type { Link, Node, Zone, ZoneKind } from './types';

/*
 * One laid-out architecture drawing: zones at the back, links over them, resources in front. Everything stands where
 * `layout.ts` put it, so nothing measures or moves in the browser. Names are HTML, so their size never scales.
 */

/** The kinds of zone AWS has an icon for. */
const AWS_ZONES: ReadonlySet<ZoneKind> = new Set<AwsZone>(['account', 'region', 'vpc', 'public', 'private']);

const at = ({ x, y, width, height }: Box): CSSProperties => ({ left: x, top: y, width, height });

/** A zone's name, over the links: on a phone a link may have to cross the zone's edge where the name stands. */
const ZoneName = ({ zone, box }: { zone: Zone; box: ZoneLayout }) => (
  <p className={`ar-name ar-name--${zone.kind}`} style={{ left: box.nameX ?? box.x, top: box.y }}>
    {AWS_ZONES.has(zone.kind) && <AwsZoneIcon size={18} zone={zone.kind as AwsZone} />}
    <b>{zone.name}</b>
    {zone.note && !box.short && <span>{zone.note}</span>}
  </p>
);

/** A moving link: the line, and light running along it towards its end. */
const LinkLine = ({ placed, arrow }: { placed: PlacedLink; arrow: string }) => {
  const { tone = 'main', dashed = false } = placed.link;
  return (
    <g className={clsx('ar-link', `ar-link--${tone}`, dashed && 'ar-link--dashed')}>
      <path className="ar-link__line" d={placed.path} markerEnd={`url(#${arrow}-${tone})`} />
      {tone === 'main' && <path className="ar-link__traffic" d={placed.path} />}
    </g>
  );
};

const LinkLabel = ({ link, box }: { link: Link; box: Box }) => (
  <span className={clsx('ar-label', `ar-label--${link.tone ?? 'main'}`)} style={at(box)}>
    {link.step && <b>{link.step}</b>}
    {link.label && <span>{link.label}</span>}
  </span>
);

const NodeBox = ({ node, box, shape, id }: { node: Node; box: Box; shape: NodeShape; id: string }) => (
  <div
    className={clsx('ar-node', `ar-node--${shape}`, node.on && 'ar-node--on', node.quiet && 'ar-node--quiet')}
    style={at(box)}
  >
    <ResourceSolid
      className="ar-node__solid"
      group={node.group}
      id={id}
      replicas={node.copies ? { min: node.copies, max: node.upTo ?? node.copies } : undefined}
      resourceType={node.type}
      size={SOLID[shape].width}
    />
    <p className="ar-node__text">
      <b className={clsx(node.mono && 'ar-node__mono')}>{node.name}</b>
      {node.detail && <span>{node.detail}</span>}
    </p>
  </div>
);

export type DrawingProps = {
  id: string;
  layout: Layout;
  shape: NodeShape;
  nodes: Node[];
  zones: Zone[];
  className: string;
};

export function Drawing({ id, layout, shape, nodes, zones, className }: DrawingProps) {
  const { width, height } = layout;
  return (
    <div className={clsx('ar', className)} style={{ width, height }}>
      {zones.map((zone) => (
        <div className={`ar-zone ar-zone--${zone.kind}`} key={zone.id} style={at(layout.zones.get(zone.id)!)} />
      ))}
      <svg aria-hidden="true" className="ar__links" height={height} width={width}>
        <defs>
          {(['main', 'quiet', 'bad'] as const).map((tone) => (
            <marker
              className={`ar-arrow ar-arrow--${tone}`}
              id={`${id}-${tone}`}
              key={tone}
              markerHeight="8"
              markerUnits="userSpaceOnUse"
              markerWidth="9"
              orient="auto"
              refX="8"
              refY="4"
              viewBox="0 0 9 8"
            >
              <path d="M0 0 L9 4 L0 8 Z" />
            </marker>
          ))}
        </defs>
        {layout.links.map((placed) => (
          <LinkLine arrow={id} key={placed.path} placed={placed} />
        ))}
      </svg>
      {zones.map((zone) => (
        <ZoneName box={layout.zones.get(zone.id)!} key={zone.id} zone={zone} />
      ))}
      {nodes.map((node) => (
        <NodeBox box={layout.nodes.get(node.id)!} id={`${id}-${node.id}`} key={node.id} node={node} shape={shape} />
      ))}
      {layout.links.map(({ link, label, path }) => label && <LinkLabel box={label} key={path} link={link} />)}
    </div>
  );
}
