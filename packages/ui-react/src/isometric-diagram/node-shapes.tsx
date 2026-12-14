/**
 * Isometric node shapes.
 *
 * Every AWS service has its own silhouette drawn around its tile, echoing the service's AWS icon where that survives
 * the isometric view: databases are stacked 2:1 cylinders, a bucket is an open bucket, a queue is a trough of queued
 * messages, CloudFront is a globe, Step Functions are steps, a container service is a plate with one cube per running
 * task. The body is painted in the AWS category colour; side faces are the same colour shaded towards a dark base, so
 * a shape reads as one solid object on the dark canvas. At most one flat, single-colour glyph sits on a face.
 *
 * The same drawing serves two sizes. In the diagram (`detail: 'diagram'`) a shape keeps its tile's footprint and the
 * height the layout reserves for it. As an icon beside a resource's name (`detail: 'icon'`, `ResourceShape`) it is
 * one copy, without its ground shadow, seam highlights or small print, and with strokes thick enough to survive
 * 20–32 px; the icon is fitted to what was drawn.
 *
 * Shapes are drawn back to front inside themselves; the renderer orders whole nodes by depth.
 */
import type { ReactElement, ReactNode } from 'react';
import { RESOURCE_CATEGORY_COLORS } from '../resource-icon/catalog.js';
import type { ScreenPoint } from './projection.js';
import type { IsoNode, IsoNodeCategory, IsoNodeGlyph, IsoNodeAccess } from './scene.js';
import {
  ACCESS_TAG_HEIGHT_PX,
  ACCESS_TAG_TEXT_START_PX,
  BADGE_OFFSET_PX,
  EXPOSURE_BADGE_TEXT,
  getAccessTagWidthPx,
  getReplicaBadgeText,
  REPLICA_BADGE_SHIFT_PX,
  SHAPE_HEIGHT_PX
} from './node-appearance.js';
import { lift, pts, round, t2s, TH, TW } from './projection.js';

// AWS category colours, tuned so the top face, both side faces and a white glyph all stay distinct on the dark
// canvas. Kept in the resource catalog, where anything drawn beside the diagram reads them too.
export const CATEGORY_COLORS: Readonly<Record<IsoNodeCategory, string>> = RESOURCE_CATEGORY_COLORS;

const GLYPH_COLOR = '#FFFFFF';
const FONT = "'Montserrat', 'Inter', sans-serif";

const channels = (color: string) => [1, 3, 5].map((index) => Number.parseInt(color.slice(index, index + 2), 16));

/** Converts `rgb(r,g,b)` back to hex so a shaded colour can be shaded again. */
const toHex = (color: string) => {
  if (color.startsWith('#')) return color;
  const values = color.match(/\d+/g)?.map(Number) ?? [0, 0, 0];
  return `#${values.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
};

/** Mixes a colour towards a dark base: 1 keeps it, 0 is the base. */
export const shade = (color: string, factor: number) => {
  const base = 18;
  const [r = 0, g = 0, b = 0] = channels(toHex(color)).map((value) => Math.round(base + (value - base) * factor));
  return `rgb(${r},${g},${b})`;
};

/** Mixes a colour towards white: 0 keeps it, 1 is white. */
export const tint = (color: string, factor: number) => {
  const [r = 0, g = 0, b = 0] = channels(toHex(color)).map((value) => Math.round(value + (255 - value) * factor));
  return `rgb(${r},${g},${b})`;
};

// Tile-unit radius → SVG ellipse radii of a circle lying on the floor.
const RX = (TW / 2) * Math.SQRT2;
const RY = (TH / 2) * Math.SQRT2;

/** `diagram`: the node in the picture. `icon`: one copy, fitted to a small square beside a name. */
export type ShapeDetail = 'diagram' | 'icon';

type Bounds = { minX: number; maxX: number; minY: number; maxY: number };

type DrawContext = {
  /** Unique, diagram-scoped prefix for this node's SVG ids (gradients). */
  idBase: string;
  shadowFilterId: string;
  icon: boolean;
  /** How much thicker strokes are drawn: an icon is shown at about a third of the diagram's scale. */
  weight: number;
  parts: ReactNode[];
  gradients: number;
  /** What the body covers on screen, without its shadow: an icon is fitted to it. */
  bounds: Bounds;
};

const push = (context: DrawContext, element: ReactElement) => {
  context.parts.push(element);
};

const key = (context: DrawContext) => `p${context.parts.length}`;

const extend = (context: DrawContext, ...points: ScreenPoint[]) => {
  for (const { x, y } of points) {
    context.bounds.minX = Math.min(context.bounds.minX, x);
    context.bounds.maxX = Math.max(context.bounds.maxX, x);
    context.bounds.minY = Math.min(context.bounds.minY, y);
    context.bounds.maxY = Math.max(context.bounds.maxY, y);
  }
};

const gradientId = (context: DrawContext) => `${context.idBase}-g${context.gradients++}`;

// ── Primitives ──

const squareShadow = (context: DrawContext, cx: number, cy: number, sx: number, sy = sx) => {
  if (context.icon) return;
  const spread = 0.18;
  push(
    context,
    <polygon
      key={key(context)}
      points={pts(
        t2s(cx - sx - spread, cy - sy - spread),
        t2s(cx + sx + spread, cy - sy - spread),
        t2s(cx + sx + spread, cy + sy + spread),
        t2s(cx - sx - spread, cy + sy + spread)
      )}
      fill="rgba(0,0,0,0.42)"
      filter={`url(#${context.shadowFilterId})`}
      transform="translate(0,4)"
    />
  );
};

const roundShadow = (context: DrawContext, cx: number, cy: number, r: number) => {
  if (context.icon) return;
  const center = t2s(cx, cy);
  push(
    context,
    <ellipse
      key={key(context)}
      cx={center.x}
      cy={center.y + 4}
      rx={RX * (r + 0.16)}
      ry={RY * (r + 0.16)}
      fill="rgba(0,0,0,0.42)"
      filter={`url(#${context.shadowFilterId})`}
    />
  );
};

/** Axis-aligned box: half-extents `sx` along tile x and `sy` along tile y, from height `z0` to `z0 + h`. */
const box = (
  context: DrawContext,
  {
    cx,
    cy,
    sx,
    sy = sx,
    h,
    z0 = 0,
    color,
    top,
    edges = true
  }: {
    cx: number;
    cy: number;
    sx: number;
    sy?: number;
    h: number;
    z0?: number;
    color: string;
    top?: string | undefined;
    edges?: boolean;
  }
) => {
  const front = t2s(cx - sx, cy - sy);
  const right = t2s(cx + sx, cy - sy);
  const back = t2s(cx + sx, cy + sy);
  const left = t2s(cx - sx, cy + sy);
  const z1 = z0 + h;
  const hex = toHex(color);
  extend(context, lift(left, z1), lift(back, z1), lift(right, z1), lift(left, z0), lift(front, z0), lift(right, z0));
  push(
    context,
    <g key={key(context)}>
      <polygon points={pts(lift(left, z1), lift(front, z1), lift(front, z0), lift(left, z0))} fill={shade(hex, 0.78)} />
      <polygon
        points={pts(lift(front, z1), lift(right, z1), lift(right, z0), lift(front, z0))}
        fill={shade(hex, 0.58)}
      />
      <polygon points={pts(lift(front, z1), lift(right, z1), lift(back, z1), lift(left, z1))} fill={top ?? hex} />
      {edges && (
        <polyline
          points={pts(lift(left, z1), lift(front, z1), lift(right, z1))}
          fill="none"
          stroke={tint(hex, 0.45)}
          strokeWidth={context.icon ? 1.8 : 1}
          strokeLinejoin="round"
          opacity={0.75}
        />
      )}
    </g>
  );
};

/** Upright cylinder of radius `r` tiles (`rTop` for a cone), from `z0` to `z0 + h`, with seam rings at height fractions. */
const cylinder = (
  context: DrawContext,
  {
    cx,
    cy,
    r,
    rTop = r,
    h,
    z0 = 0,
    color,
    rings = [],
    topColor
  }: {
    cx: number;
    cy: number;
    r: number;
    rTop?: number;
    h: number;
    z0?: number;
    color: string;
    rings?: number[];
    topColor?: string;
  }
) => {
  const center = t2s(cx, cy);
  const rx = RX * r;
  const ry = RY * r;
  const rxTop = RX * rTop;
  const ryTop = RY * rTop;
  const bottom = center.y - z0;
  const top = center.y - z0 - h;
  const hex = toHex(color);
  const id = gradientId(context);
  extend(
    context,
    { x: center.x - rx, y: bottom + ry },
    { x: center.x + rx, y: bottom + ry },
    { x: center.x - rxTop, y: top - ryTop },
    { x: center.x + rxTop, y: top - ryTop }
  );
  const side = `M ${round(center.x - rxTop)} ${round(top)} L ${round(center.x - rx)} ${round(bottom)} A ${round(rx)} ${round(ry)} 0 0 0 ${round(center.x + rx)} ${round(bottom)} L ${round(center.x + rxTop)} ${round(top)} A ${round(rxTop)} ${round(ryTop)} 0 0 1 ${round(center.x - rxTop)} ${round(top)} Z`;
  push(
    context,
    <g key={key(context)}>
      <defs>
        <linearGradient id={id} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor={shade(hex, 0.88)} />
          <stop offset="0.45" stopColor={shade(hex, 0.72)} />
          <stop offset="1" stopColor={shade(hex, 0.5)} />
        </linearGradient>
      </defs>
      <path d={side} fill={`url(#${id})`} />
      {rings.map((fraction) => {
        const y = bottom - h * fraction;
        const ringRx = rx + (rxTop - rx) * fraction;
        const ringRy = ry + (ryTop - ry) * fraction;
        return (
          <g key={fraction}>
            <path
              d={`M ${round(center.x - ringRx)} ${round(y)} A ${round(ringRx)} ${round(ringRy)} 0 0 0 ${round(center.x + ringRx)} ${round(y)}`}
              fill="none"
              stroke={shade(hex, 0.42)}
              strokeWidth={context.icon ? 3 : 1.6}
            />
            {!context.icon && (
              <path
                d={`M ${round(center.x - ringRx)} ${round(y + 1.6)} A ${round(ringRx)} ${round(ringRy)} 0 0 0 ${round(center.x + ringRx)} ${round(y + 1.6)}`}
                fill="none"
                stroke={tint(hex, 0.25)}
                strokeWidth={0.8}
                opacity={0.5}
              />
            )}
          </g>
        );
      })}
      <ellipse cx={center.x} cy={top} rx={rxTop} ry={ryTop} fill={topColor ?? hex} />
      <path
        d={`M ${round(center.x - rxTop)} ${round(top)} A ${round(rxTop)} ${round(ryTop)} 0 0 0 ${round(center.x + rxTop)} ${round(top)}`}
        fill="none"
        stroke={tint(hex, 0.45)}
        strokeWidth={context.icon ? 1.8 : 1}
        opacity={0.75}
      />
    </g>
  );
};

/**
 * Upright prism over a regular polygon of `sides` corners, `r` tiles from centre to corner, from `z0` to `z0 + h`.
 * Each side face is shaded by where it faces, like a box's: towards the flow's source lighter, sideways darker.
 */
const prism = (
  context: DrawContext,
  {
    cx,
    cy,
    r,
    sides,
    h,
    z0 = 0,
    color,
    top,
    rotation = 0
  }: {
    cx: number;
    cy: number;
    r: number;
    sides: number;
    h: number;
    z0?: number;
    color: string;
    top?: string;
    rotation?: number;
  }
) => {
  const hex = toHex(color);
  const corners = Array.from({ length: sides }, (_, index) => {
    const angle = rotation + (index / sides) * Math.PI * 2;
    return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
  });
  const z1 = z0 + h;
  const faces = corners
    .map((from, index) => {
      const to = corners[(index + 1) % sides] ?? from;
      const normal = Math.atan2((from.y + to.y) / 2 - cy, (from.x + to.x) / 2 - cx);
      return { from, to, normal };
    })
    // Faces whose outward normal points towards the viewer, who looks along +x +y.
    .filter(({ normal }) => Math.cos(normal) + Math.sin(normal) < 0)
    // Back to front.
    .sort((a, b) => b.from.x + b.from.y + b.to.x + b.to.y - (a.from.x + a.from.y + a.to.x + a.to.y));
  for (const corner of corners) extend(context, lift(t2s(corner.x, corner.y), z0), lift(t2s(corner.x, corner.y), z1));
  push(
    context,
    <g key={key(context)}>
      {faces.map(({ from, to, normal }) => {
        // Facing -x is the lit face (0.78), facing -y the shaded one (0.58), as on a box.
        const light = 0.68 - 0.1 * Math.sin(normal - Math.PI * 1.25) * Math.SQRT2;
        const a = t2s(from.x, from.y);
        const b = t2s(to.x, to.y);
        return (
          <polygon
            key={`${round(normal)}`}
            points={pts(lift(a, z1), lift(b, z1), lift(b, z0), lift(a, z0))}
            fill={shade(hex, Math.min(0.82, Math.max(0.54, light)))}
          />
        );
      })}
      <polygon points={pts(...corners.map((corner) => lift(t2s(corner.x, corner.y), z1)))} fill={top ?? hex} />
      <polygon
        points={pts(...corners.map((corner) => lift(t2s(corner.x, corner.y), z1)))}
        fill="none"
        stroke={tint(hex, 0.45)}
        strokeWidth={context.icon ? 1.8 : 1}
        strokeLinejoin="round"
        opacity={0.6}
      />
    </g>
  );
};

// ── Glyphs ── drawn in a 24×24 box with white strokes; mapped onto a top face or an upright face.

const GLYPH_SIZE = 24;
const strokes = (width: number) =>
  ({
    fill: 'none',
    stroke: GLYPH_COLOR,
    strokeWidth: width,
    strokeLinecap: 'round',
    strokeLinejoin: 'round'
  }) as const;

/** Each glyph at a stroke weight: 1 in the diagram, thicker in an icon. */
const GLYPHS: Record<IsoNodeGlyph, (weight: number) => ReactNode> = {
  lambda: (w) => <path d="M6 20 L12 8.5 M8 4 H11 L18 20 H20.5" {...strokes(2.6 * w)} />,
  // A prompt: the script runs once while the stack deploys.
  script: (w) => <path d="M4.5 6.5 L10.5 12 L4.5 17.5 M13 18 H20" {...strokes(2.6 * w)} />,
  // Code CloudFormation calls for each of the definition's instances.
  braces: (w) => (
    <path
      d="M9 4 C6.5 4 6.5 5.5 6.5 8 V9.5 C6.5 11 5.5 12 4 12 C5.5 12 6.5 13 6.5 14.5 V16 C6.5 18.5 6.5 20 9 20 M15 4 C17.5 4 17.5 5.5 17.5 8 V9.5 C17.5 11 18.5 12 20 12 C18.5 12 17.5 13 17.5 14.5 V16 C17.5 18.5 17.5 20 15 20"
      {...strokes(2.3 * w)}
    />
  ),
  // Two-way arrows along the glyph's vertical.
  websocket: (w) => (
    <path d="M8.5 20 V4.5 M5 8 L8.5 4.5 L12 8 M15.5 4 V19.5 M12 16 L15.5 19.5 L19 16" {...strokes(2.2 * w)} />
  ),
  graphql: (w) => (
    <g {...strokes(1.8 * w)}>
      <path d="M12 3 L19.8 7.5 V16.5 L12 21 L4.2 16.5 V7.5 Z" />
      <path d="M12 3 L19.8 16.5 H4.2 Z" />
    </g>
  ),
  mcp: (w) => <path d="M9 3 V8 M15 3 V8 M6 8 H18 V11 A6 6 0 0 1 6 11 Z M12 17 V21.5" {...strokes(2.2 * w)} />,
  leaf: (w) => (
    <path d="M5 19.5 C5 10 11 4.5 20 4.5 C20 13 14.5 19.5 5 19.5 Z M5 19.5 L14 10.5" {...strokes(2.2 * w)} />
  ),
  bolt: () => <path d="M13.5 2.5 L5 13.5 H11 L10 21.5 L19 10 H13 Z" fill={GLYPH_COLOR} />,
  browser: (w) => (
    <g {...strokes(1.9 * w)}>
      <rect x={3} y={4.5} width={18} height={15} rx={2} />
      <path d="M3 9 H21" />
    </g>
  ),
  code: (w) => (
    <path d="M8.5 6.5 L3 12 L8.5 17.5 M15.5 6.5 L21 12 L15.5 17.5 M13.5 4.5 L10.5 19.5" {...strokes(2.2 * w)} />
  ),
  // Its points aim at the glyph box's corners, which land on the top face's corners: a four-point star on screen.
  spark: () => <path d="M3 3 L12 8.6 L21 3 L15.4 12 L21 21 L12 15.4 L3 21 L8.6 12 Z" fill={GLYPH_COLOR} />,
  flow: (w) => (
    <g {...strokes(1.9 * w)}>
      <rect x={3} y={3} width={7} height={7} rx={1} />
      <rect x={14} y={14} width={7} height={7} rx={1} />
      <path d="M6.5 10 V17.5 H14" />
    </g>
  ),
  globe: (w) => (
    <g {...strokes(1.7 * w)}>
      <circle cx={12} cy={12} r={9} />
      <ellipse cx={12} cy={12} rx={4} ry={9} />
      <path d="M3 12 H21" />
    </g>
  ),
  // One way in, three ways out: drawn on a top face, the glyph's "up" is the flow direction.
  fan: (w) => (
    <g>
      <path d="M12 21.5 V12.5 M12 12.5 L5 4.5 M12 12.5 V3.5 M12 12.5 L19 4.5" {...strokes(2.3 * w)} />
      <circle cx={5} cy={4.5} r={2.2 * Math.min(w, 1.4)} fill={GLYPH_COLOR} />
      <circle cx={12} cy={3.5} r={2.2 * Math.min(w, 1.4)} fill={GLYPH_COLOR} />
      <circle cx={19} cy={4.5} r={2.2 * Math.min(w, 1.4)} fill={GLYPH_COLOR} />
    </g>
  ),
  // Framework marks, simplified to one colour and drawn here: the diagram uses no artwork files.
  nextjs: (w) => (
    <g {...strokes(1.9 * w)}>
      <circle cx={12} cy={12} r={9.5} />
      <path d="M8.5 16.5 V7.5 L17 18.5 M15.5 7.5 V13" />
    </g>
  ),
  astro: (w) => (
    <g {...strokes(2.2 * w)}>
      <path d="M6 18 L10.3 4.5 H13.7 L18 18 C15.5 16.6 8.5 16.6 6 18 Z" />
      <path d="M10 19.5 C10.5 22 13.5 22 14 19.5" />
    </g>
  ),
  nuxt: (w) => <path d="M2.5 19 L8.5 8.5 L14.5 19 Z M12.5 15.5 L16 9.5 L21.5 19 H14.5" {...strokes(2.1 * w)} />,
  sveltekit: (w) => (
    <path
      d="M16.5 6.5 C14.5 3.5 7.5 4 7.5 8.5 C7.5 12.5 16.5 11.5 16.5 15.5 C16.5 20 9.5 20.5 7.5 17.5"
      {...strokes(2.6 * w)}
    />
  ),
  solidstart: (w) => (
    <path d="M4.5 9 L12 5.5 L19.5 8.5 L12 12 Z M4.5 15.5 L12 12 L19.5 15 L12 18.5 Z" {...strokes(2 * w)} />
  ),
  tanstack: (w) => (
    <g {...strokes(2.1 * w)}>
      <circle cx={12} cy={12} r={9.5} />
      <path d="M7.5 8.5 H16.5 M12 8.5 V17" />
    </g>
  ),
  remix: (w) => (
    <path
      d="M7 19.5 V4.5 H13.5 C18 4.5 18 11.5 13.5 11.5 H7 M12.5 11.5 C16.5 11.5 16.5 14 16.5 19.5"
      {...strokes(2.4 * w)}
    />
  )
};

const glyphMatrix = (origin: ScreenPoint, alongX: ScreenPoint, alongY: ScreenPoint) =>
  [
    (alongX.x - origin.x) / GLYPH_SIZE,
    (alongX.y - origin.y) / GLYPH_SIZE,
    (alongY.x - origin.x) / GLYPH_SIZE,
    (alongY.y - origin.y) / GLYPH_SIZE,
    origin.x,
    origin.y
  ]
    .map(round)
    .join(',');

/** Draws a glyph on the parallelogram given by its top-left corner and the ends of its x and y axes. */
const placeGlyph = (
  context: DrawContext,
  glyph: IsoNodeGlyph,
  opacity: number,
  [origin, alongX, alongY]: [ScreenPoint, ScreenPoint, ScreenPoint]
) => {
  push(
    context,
    <g key={key(context)} transform={`matrix(${glyphMatrix(origin, alongX, alongY)})`} opacity={opacity}>
      {GLYPHS[glyph](context.weight)}
    </g>
  );
};

/**
 * Lays a glyph flat on the floor plane at height `z`, centred on tile (cx, cy), `s` tiles from centre to edge. The
 * glyph's top-left corner sits on the face's back corner, its x axis runs down-right and its y axis down-left; the
 * flow direction (tile +x, up-right on screen) is the glyph's "up".
 */
const glyphOnTop = (
  context: DrawContext,
  {
    glyph,
    cx,
    cy,
    s,
    z,
    opacity = 0.95
  }: { glyph: IsoNodeGlyph; cx: number; cy: number; s: number; z: number; opacity?: number }
) => {
  placeGlyph(context, glyph, opacity, [
    lift(t2s(cx + s, cy + s), z),
    lift(t2s(cx + s, cy - s), z),
    lift(t2s(cx - s, cy + s), z)
  ]);
};

/**
 * Stands a glyph upright on the plane `x` tiles across, the plane of a box's lit face, which faces where the flow comes
 * from. It spans tile y from `y0` (its left edge on screen) to `y1`, and heights `z0` to `z1`.
 */
const glyphOnFace = (
  context: DrawContext,
  {
    glyph,
    x,
    y0,
    y1,
    z0,
    z1,
    opacity = 0.95
  }: { glyph: IsoNodeGlyph; x: number; y0: number; y1: number; z0: number; z1: number; opacity?: number }
) => {
  placeGlyph(context, glyph, opacity, [lift(t2s(x, y0), z1), lift(t2s(x, y1), z1), lift(t2s(x, y0), z0)]);
};

const lineOnTop = (context: DrawContext, points: ScreenPoint[], width = 2) => {
  push(
    context,
    <polyline
      key={key(context)}
      points={pts(...points)}
      fill="none"
      stroke={GLYPH_COLOR}
      strokeWidth={width * context.weight}
      strokeLinecap="round"
      strokeLinejoin="round"
      opacity={0.92}
    />
  );
};

const smallText = (context: DrawContext, point: ScreenPoint, text: string) => {
  push(
    context,
    <text
      key={key(context)}
      x={point.x}
      y={point.y + 0.5}
      textAnchor="middle"
      dominantBaseline="central"
      fill={GLYPH_COLOR}
      opacity={0.9}
      fontFamily={FONT}
      fontSize={8.5}
      fontWeight={700}
    >
      {text}
    </text>
  );
};

/** An upright person facing the viewer, standing on `foot`, `height` units tall. */
const figure = (context: DrawContext, foot: ScreenPoint, height: number, color: string) => {
  const head = height * 0.27;
  const width = height * 0.46;
  extend(context, { x: foot.x - width, y: foot.y }, { x: foot.x + width, y: foot.y - height });
  push(
    context,
    <g key={key(context)} fill={color}>
      <path
        d={`M ${round(foot.x - width)} ${round(foot.y)} C ${round(foot.x - width)} ${round(foot.y - height * 0.62)}, ${round(foot.x + width)} ${round(foot.y - height * 0.62)}, ${round(foot.x + width)} ${round(foot.y)} Z`}
      />
      <circle cx={foot.x} cy={foot.y - height + head} r={head} />
    </g>
  );
};

// ── Shapes ──

const MAX_TASK_SLOTS = 4;

const drawContainer = (context: DrawContext, node: IsoNode, color: string) => {
  const { x: cx, y: cy } = node.tile;
  const running = context.icon ? 1 : Math.min(node.replicas?.min ?? 1, MAX_TASK_SLOTS);
  const slots = context.icon ? 1 : Math.min(Math.max(node.replicas?.max ?? 1, running), MAX_TASK_SLOTS);
  squareShadow(context, cx, cy, 0.62);
  box(context, { cx, cy, sx: context.icon ? 0.54 : 0.64, h: 5, color: shade(color, 0.62), top: shade(color, 0.74) });
  if (slots === 1) {
    box(context, { cx, cy, sx: context.icon ? 0.4 : 0.36, h: 24, z0: 5, color, top: tint(color, 0.06) });
    return;
  }
  // A 2×2 grid of task slots, filled back to front: solid cubes run, dashed ones are capacity up to the maximum.
  const grid = [
    { x: 0.28, y: 0.28 },
    { x: -0.28, y: 0.28 },
    { x: 0.28, y: -0.28 },
    { x: -0.28, y: -0.28 }
  ];
  const ghost = tint(color, 0.2);
  grid.slice(0, slots).forEach((slot, index) => {
    const x = cx + slot.x;
    const y = cy + slot.y;
    if (index < running) {
      box(context, { cx: x, cy: y, sx: 0.2, h: 20, z0: 5, color, top: tint(color, 0.06) });
      return;
    }
    const corners = [t2s(x - 0.2, y - 0.2), t2s(x + 0.2, y - 0.2), t2s(x + 0.2, y + 0.2), t2s(x - 0.2, y + 0.2)];
    const [front = corners[0]!, right = corners[0]!, , left = corners[0]!] = corners;
    push(
      context,
      <g key={key(context)} fill="none" stroke={ghost} strokeDasharray="3 3" strokeWidth={1}>
        <polygon points={pts(...corners.map((corner) => lift(corner, 25)))} opacity={0.75} />
        <polyline points={pts(lift(left, 25), lift(left, 5))} opacity={0.5} />
        <polyline points={pts(lift(front, 25), lift(front, 5))} opacity={0.5} />
        <polyline points={pts(lift(right, 25), lift(right, 5))} opacity={0.5} />
      </g>
    );
  });
};

const drawDatabase = (context: DrawContext, node: IsoNode, color: string) => {
  const { x: cx, y: cy } = node.tile;
  const instances = context.icon ? 1 : Math.min(node.replicas?.min ?? 1, 3);
  const height = SHAPE_HEIGHT_PX.database;
  if (instances === 1) {
    roundShadow(context, cx, cy, 0.5);
    cylinder(context, { cx, cy, r: 0.5, h: height, color, rings: [0.34, 0.67], topColor: tint(color, 0.08) });
    if (node.glyph) glyphOnTop(context, { glyph: node.glyph, cx, cy, s: context.icon ? 0.34 : 0.3, z: height });
    return;
  }
  // The writer and its readers stand side by side at equal depth, so none hides another.
  const step = instances === 2 ? 0.3 : 0.4;
  const r = instances === 2 ? 0.36 : 0.27;
  const offsets = instances === 2 ? [-step, step] : [-step, 0, step];
  squareShadow(context, cx, cy, 0.5, 0.5);
  offsets.forEach((offset, index) => {
    const x = cx + offset;
    const y = cy - offset;
    cylinder(context, {
      cx: x,
      cy: y,
      r,
      h: height - 2,
      color: index === 0 ? color : shade(color, 0.92),
      rings: [0.34, 0.67],
      topColor: index === 0 ? tint(color, 0.08) : color
    });
    smallText(context, lift(t2s(x, y), height - 2), index === 0 ? 'W' : 'R');
  });
};

/**
 * Low shapes stand taller as an icon: a 10-unit slab fitted to a 20 px square is a sliver whose mark nobody can read.
 * The silhouette stays the same object.
 */
const ICON_HEIGHT_PX: Partial<Record<IsoNode['shape'], number>> = {
  function: 17,
  'load-balancer': 13,
  topic: 13,
  bus: 11,
  stream: 15,
  brokers: 17,
  workflow: 18,
  schedule: 13,
  email: 13,
  nat: 16,
  'user-pool': 18
};

const drawShape = (context: DrawContext, node: IsoNode) => {
  const { x: cx, y: cy } = node.tile;
  const color = CATEGORY_COLORS[node.category];
  const height = (context.icon ? ICON_HEIGHT_PX[node.shape] : undefined) ?? SHAPE_HEIGHT_PX[node.shape];
  const topColor = tint(color, 0.06);
  const glyph = node.glyph;
  const icon = context.icon;
  const p = (dx: number, dy: number, z: number) => lift(t2s(cx + dx, cy + dy), z);

  switch (node.shape) {
    case 'function': {
      // Lambda: a slab with the lambda sign, or what the function is for, on top.
      squareShadow(context, cx, cy, 0.44);
      box(context, { cx, cy, sx: 0.44, h: height, color, top: topColor });
      if (glyph) glyphOnTop(context, { glyph, cx, cy, s: icon ? 0.36 : 0.3, z: height });
      return;
    }
    case 'deck': {
      // A group of functions or batch jobs: a short stack of slabs, the top one in full colour with its glyph.
      squareShadow(context, cx, cy, 0.46);
      const slabs = 3;
      const slabHeight = 6;
      const step = (height - slabHeight) / (slabs - 1);
      for (let index = 0; index < slabs; index++) {
        const isTop = index === slabs - 1;
        box(context, {
          cx,
          cy,
          sx: 0.44,
          h: slabHeight,
          z0: index * step,
          color: isTop ? color : shade(color, 0.8 + index * 0.06),
          top: isTop ? topColor : shade(color, 0.9)
        });
      }
      if (glyph) glyphOnTop(context, { glyph, cx, cy, s: 0.3, z: height });
      return;
    }
    case 'container':
      drawContainer(context, node, color);
      return;
    case 'batch': {
      // A stack of job trays waiting for compute.
      squareShadow(context, cx, cy, 0.48);
      box(context, { cx, cy, sx: 0.48, h: 6, color: shade(color, 0.9) });
      box(context, { cx, cy, sx: 0.48, h: 6, z0: 8, color: shade(color, 0.95) });
      box(context, { cx, cy, sx: 0.48, h: 6, z0: 16, color, top: topColor });
      return;
    }
    case 'server': {
      // An EC2 instance: a tower with vents on its lit face.
      squareShadow(context, cx, cy, 0.36);
      box(context, { cx, cy, sx: 0.36, h: height, color, top: topColor });
      for (const z of icon ? [10, 20] : [8, 14, 20]) {
        lineOnTop(context, [p(-0.36, 0.22, z), p(-0.36, -0.22, z)], 1.4);
      }
      return;
    }
    case 'agent': {
      // An agent runtime: a head with two eyes on its lit face and an antenna with a spark.
      squareShadow(context, cx, cy, 0.4);
      const headHeight = height - 6;
      box(context, { cx, cy, sx: 0.36, h: headHeight, color, top: topColor });
      for (const dy of [0.15, -0.15]) {
        const eye = p(-0.36, dy, headHeight * 0.55);
        push(
          context,
          <ellipse
            key={key(context)}
            cx={eye.x}
            cy={eye.y}
            rx={icon ? 3.4 : 2.6}
            ry={icon ? 4 : 3.2}
            fill={GLYPH_COLOR}
            opacity={0.95}
          />
        );
      }
      const base = p(0, 0, headHeight);
      const tip = p(0, 0, height - 3);
      extend(context, { x: tip.x, y: tip.y - 3 });
      lineOnTop(context, [base, tip], 1.6);
      push(context, <circle key={key(context)} cx={tip.x} cy={tip.y} r={icon ? 3.6 : 2.6} fill={GLYPH_COLOR} />);
      return;
    }
    case 'tool': {
      // An agent's tool: a stepped pedestal whose raised top carries what the tool is.
      squareShadow(context, cx, cy, 0.42);
      box(context, { cx, cy, sx: 0.42, h: 5, color: shade(color, 0.8), top: shade(color, 0.9) });
      box(context, { cx, cy, sx: 0.3, h: height - 5, z0: 5, color, top: topColor });
      if (glyph) glyphOnTop(context, { glyph, cx, cy, s: icon ? 0.28 : 0.24, z: height });
      return;
    }
    case 'construct': {
      // Building blocks: two cubes on the floor and one on top.
      squareShadow(context, cx, cy, 0.46);
      box(context, { cx: cx + 0.22, cy: cy + 0.2, sx: 0.22, h: 13, color });
      box(context, { cx: cx - 0.22, cy: cy + 0.2, sx: 0.22, h: 13, color: shade(color, 0.94) });
      box(context, { cx: cx + 0.02, cy: cy - 0.22, sx: 0.22, h: 13, color: shade(color, 0.97) });
      box(context, { cx: cx + 0.1, cy: cy + 0.06, sx: 0.22, h: 13, z0: 13, color, top: topColor });
      return;
    }
    case 'database':
      drawDatabase(context, node, color);
      return;
    case 'key-value': {
      // DynamoDB: a square table of two row bands with its grid on top.
      squareShadow(context, cx, cy, 0.5);
      box(context, { cx, cy, sx: 0.5, h: 7, color: shade(color, 0.9) });
      box(context, { cx, cy, sx: 0.5, h: 7, z0: 9, color, top: topColor });
      const z = 16;
      const grid = shade(color, 0.5);
      const width = icon ? 2.6 : 1.4;
      push(
        context,
        <g key={key(context)} stroke={grid} strokeWidth={width} strokeLinecap="round">
          {[0.17, -0.17].map((offset) => (
            <g key={offset}>
              <line
                x1={p(offset, 0.44, z).x}
                y1={p(offset, 0.44, z).y}
                x2={p(offset, -0.44, z).x}
                y2={p(offset, -0.44, z).y}
              />
              <line
                x1={p(0.44, offset, z).x}
                y1={p(0.44, offset, z).y}
                x2={p(-0.44, offset, z).x}
                y2={p(-0.44, offset, z).y}
              />
            </g>
          ))}
        </g>
      );
      return;
    }
    case 'cache': {
      // ElastiCache: a stack of two discs with a bolt on its front.
      roundShadow(context, cx, cy, 0.46);
      cylinder(context, { cx, cy, r: 0.46, h: 10, color: shade(color, 0.9) });
      cylinder(context, { cx, cy, r: 0.46, h: 10, z0: 12, color, topColor: tint(color, 0.08) });
      const front = p(0, 0, 0);
      const boltHeight = icon ? 22 : 17;
      push(
        context,
        <g
          key={key(context)}
          transform={`translate(${round(front.x - boltHeight / 2)},${round(front.y + RY * 0.46 - boltHeight - 2)}) scale(${round(boltHeight / GLYPH_SIZE)})`}
        >
          <path
            d="M13.5 2.5 L5 13.5 H11 L10 21.5 L19 10 H13 Z"
            fill={GLYPH_COLOR}
            stroke={shade(color, 0.4)}
            strokeWidth={1.2}
          />
        </g>
      );
      return;
    }
    case 'memory': {
      // AgentCore memory: a memory chip on its pins.
      squareShadow(context, cx, cy, 0.44);
      for (const offset of [0.24, 0, -0.24]) {
        box(context, {
          cx: cx - 0.36,
          cy: cy + offset,
          sx: 0.06,
          sy: 0.06,
          h: 4,
          color: tint(color, 0.5),
          edges: false
        });
        box(context, {
          cx: cx + offset,
          cy: cy - 0.36,
          sx: 0.06,
          sy: 0.06,
          h: 4,
          color: tint(color, 0.5),
          edges: false
        });
      }
      box(context, { cx, cy, sx: 0.34, h: 8, z0: 3, color, top: topColor });
      box(context, { cx, cy, sx: 0.17, h: 2, z0: 11, color: tint(color, 0.3), top: tint(color, 0.45), edges: false });
      return;
    }
    case 'search': {
      // OpenSearch: a magnifying glass standing on a disc.
      roundShadow(context, cx, cy, 0.46);
      cylinder(context, { cx, cy, r: 0.46, h: 9, color: shade(color, 0.92), topColor: color });
      const lensRadius = icon ? 9.5 : 8.5;
      const lens = p(0.06, 0.06, height - lensRadius - 1);
      const handleEnd = { x: lens.x + lensRadius * 1.25, y: lens.y + lensRadius * 1.55 };
      extend(
        context,
        { x: lens.x - lensRadius, y: lens.y - lensRadius },
        { x: lens.x + lensRadius, y: lens.y + lensRadius }
      );
      push(
        context,
        <g key={key(context)}>
          <line
            x1={lens.x + lensRadius * 0.6}
            y1={lens.y + lensRadius * 0.6}
            x2={handleEnd.x}
            y2={handleEnd.y}
            stroke={shade(color, 0.55)}
            strokeWidth={icon ? 6 : 4.5}
            strokeLinecap="round"
          />
          <circle cx={lens.x} cy={lens.y} r={lensRadius} fill="rgba(255,255,255,0.22)" />
          <circle cx={lens.x} cy={lens.y} r={lensRadius} fill="none" stroke={GLYPH_COLOR} strokeWidth={icon ? 4 : 3} />
        </g>
      );
      return;
    }
    case 'queue': {
      // SQS: a trough with messages queued along the flow axis.
      squareShadow(context, cx, cy, 0.7, 0.3);
      box(context, { cx, cy, sx: 0.72, sy: 0.32, h: 6, color: shade(color, 0.62), top: shade(color, 0.5) });
      for (const dx of icon ? [0.44, 0, -0.44] : [0.48, 0.16, -0.16, -0.48]) {
        box(context, {
          cx: cx + dx,
          cy,
          sx: icon ? 0.15 : 0.12,
          sy: 0.24,
          h: 14,
          z0: 6,
          color,
          top: tint(color, 0.1)
        });
      }
      return;
    }
    case 'topic': {
      // SNS: a disc broadcasting to its subscribers.
      roundShadow(context, cx, cy, 0.5);
      cylinder(context, { cx, cy, r: 0.5, h: height, color, topColor });
      const hub = p(0, 0, height);
      const spokes = icon ? 5 : 6;
      for (let index = 0; index < spokes; index++) {
        const angle = (index / spokes) * Math.PI * 2 + 0.3;
        const spoke = p(Math.cos(angle) * 0.36, Math.sin(angle) * 0.36, height);
        lineOnTop(context, [hub, spoke], 1.4);
        push(
          context,
          <ellipse
            key={key(context)}
            cx={spoke.x}
            cy={spoke.y}
            rx={icon ? 4.4 : 3.2}
            ry={icon ? 2.6 : 1.9}
            fill={GLYPH_COLOR}
          />
        );
      }
      push(context, <ellipse key={key(context)} cx={hub.x} cy={hub.y} rx={5} ry={2.8} fill={GLYPH_COLOR} />);
      return;
    }
    case 'bus': {
      // EventBridge: a ring the events ride on to whichever rule matches.
      roundShadow(context, cx, cy, 0.54);
      cylinder(context, { cx, cy, r: 0.54, h: 6, color, topColor: tint(color, 0.06) });
      const center = lift(t2s(cx, cy), 6);
      push(
        context,
        <ellipse key={key(context)} cx={center.x} cy={center.y} rx={RX * 0.3} ry={RY * 0.3} fill={shade(color, 0.35)} />
      );
      // Three events on the ring, back to front.
      for (const angle of [Math.PI * 0.25, Math.PI * 0.95, Math.PI * 1.55]) {
        box(context, {
          cx: cx + Math.cos(angle) * 0.42,
          cy: cy + Math.sin(angle) * 0.42,
          sx: icon ? 0.1 : 0.08,
          h: height - 6,
          z0: 6,
          color: tint(color, 0.25),
          top: tint(color, 0.45),
          edges: false
        });
      }
      return;
    }
    case 'stream': {
      // Kinesis: three staggered lanes of records moving along the flow axis.
      squareShadow(context, cx, cy, 0.7, 0.4);
      box(context, { cx, cy, sx: 0.72, sy: 0.42, h: 4, color: shade(color, 0.62), top: shade(color, 0.5) });
      const lanes = [
        { dy: 0.24, shift: 0.1 },
        { dy: 0, shift: -0.12 },
        { dy: -0.24, shift: 0.04 }
      ];
      for (const lane of lanes) {
        for (const dx of icon ? [0.36, -0.2] : [0.42, 0, -0.42]) {
          box(context, {
            cx: cx + dx + lane.shift,
            cy: cy + lane.dy,
            sx: icon ? 0.2 : 0.14,
            sy: icon ? 0.09 : 0.08,
            h: height - 4,
            z0: 4,
            color,
            top: tint(color, 0.1),
            edges: false
          });
        }
      }
      return;
    }
    case 'brokers': {
      // Kafka (MSK): a cluster of brokers on one plate.
      squareShadow(context, cx, cy, 0.52);
      box(context, { cx, cy, sx: 0.52, h: 3, color: shade(color, 0.62), top: shade(color, 0.5) });
      for (const [dx, dy] of [
        [0.2, 0.2],
        [-0.26, 0.18],
        [0.18, -0.26]
      ] as const) {
        cylinder(context, {
          cx: cx + dx,
          cy: cy + dy,
          r: 0.19,
          h: height - 3,
          z0: 3,
          color,
          topColor: tint(color, 0.1)
        });
      }
      return;
    }
    case 'workflow': {
      // Step Functions: three steps rising along the flow.
      squareShadow(context, cx, cy, 0.5);
      for (const index of [2, 1, 0]) {
        box(context, {
          cx: cx - 0.34 + index * 0.34,
          cy,
          sx: 0.17,
          sy: 0.44,
          h: (height * (index + 1)) / 3,
          color: index === 2 ? color : shade(color, 0.94 + index * 0.03),
          top: tint(color, 0.06 + index * 0.04)
        });
      }
      return;
    }
    case 'schedule': {
      // EventBridge Scheduler: a square clock face.
      squareShadow(context, cx, cy, 0.42);
      box(context, { cx, cy, sx: 0.42, h: height, color, top: topColor });
      const center = t2s(cx, cy);
      push(
        context,
        <ellipse
          key={key(context)}
          cx={center.x}
          cy={center.y - height}
          rx={RX * 0.3}
          ry={RY * 0.3}
          fill="none"
          stroke={GLYPH_COLOR}
          strokeOpacity={0.9}
          strokeWidth={1.5 * context.weight}
        />
      );
      lineOnTop(context, [p(0.2, 0, height), p(0, 0, height), p(0, -0.13, height)], 1.8);
      return;
    }
    case 'email': {
      // SES: an envelope lying flat, its flap folded towards the centre.
      squareShadow(context, cx, cy, 0.5, 0.36);
      box(context, { cx, cy, sx: 0.5, sy: 0.36, h: height, color, top: topColor });
      lineOnTop(context, [p(0.5, 0.36, height), p(0.02, 0, height), p(0.5, -0.36, height)], 1.6);
      return;
    }
    case 'bucket':
    case 'hosting': {
      // S3: an open bucket, a truncated cone with a dark inside. A hosting bucket serves a site through CloudFront,
      // so its inside shows the globe.
      roundShadow(context, cx, cy, 0.42);
      const bucketHeight = SHAPE_HEIGHT_PX.bucket;
      cylinder(context, {
        cx,
        cy,
        r: 0.4,
        rTop: 0.54,
        h: bucketHeight,
        color,
        rings: [0.82],
        topColor: shade(color, 0.45)
      });
      const rim = lift(t2s(cx, cy), bucketHeight);
      push(
        context,
        <g key={key(context)}>
          <ellipse
            cx={rim.x}
            cy={rim.y}
            rx={RX * 0.54}
            ry={RY * 0.54}
            fill="none"
            stroke={tint(color, 0.35)}
            strokeWidth={icon ? 3 : 2}
          />
          <ellipse cx={rim.x} cy={rim.y + 2} rx={RX * 0.46} ry={RY * 0.42} fill={shade(color, 0.32)} />
        </g>
      );
      if (node.shape === 'hosting') glyphOnTop(context, { glyph: 'globe', cx, cy, s: 0.26, z: bucketHeight - 2 });
      return;
    }
    case 'filesystem': {
      // EFS: a drawer of folders standing on their edges, their tabs up.
      squareShadow(context, cx, cy, 0.5);
      box(context, { cx, cy, sx: 0.5, h: 9, color: shade(color, 0.9), top: shade(color, 0.5) });
      const folders = icon ? [0.2, -0.2] : [0.26, 0, -0.26];
      folders.forEach((dx, index) => {
        const tab = index % 2 === 0 ? 0.18 : -0.18;
        box(context, { cx: cx + dx, cy, sx: icon ? 0.07 : 0.05, sy: 0.4, h: height - 12, z0: 6, color, top: topColor });
        box(context, {
          cx: cx + dx,
          cy: cy + tab,
          sx: icon ? 0.07 : 0.05,
          sy: 0.13,
          h: 3,
          z0: height - 6,
          color,
          top: topColor
        });
      });
      return;
    }
    case 'api': {
      // API Gateway: a gate the traffic passes through, two pillars and a lintel on a base plate, with the kind of API
      // standing in its opening.
      squareShadow(context, cx, cy, 0.4, 0.62);
      box(context, { cx, cy, sx: 0.4, sy: 0.64, h: 4, color: shade(color, 0.6), top: shade(color, 0.72) });
      box(context, { cx, cy: cy + 0.48, sx: 0.14, sy: 0.14, h: 26, z0: 4, color });
      if (glyph) glyphOnFace(context, { glyph, x: cx, y0: cy + 0.3, y1: cy - 0.3, z0: 6, z1: 28 });
      box(context, { cx, cy: cy - 0.48, sx: 0.14, sy: 0.14, h: 26, z0: 4, color });
      box(context, { cx, cy, sx: 0.17, sy: 0.64, h: 8, z0: 30, color, top: tint(color, 0.08) });
      return;
    }
    case 'graph-api': {
      // AppSync: a hexagon, as GraphQL's mark, with the mark on top.
      const r = 0.52;
      roundShadow(context, cx, cy, 0.46);
      prism(context, { cx, cy, r, sides: 6, h: 18, color, top: topColor, rotation: Math.PI / 4 });
      if (glyph) glyphOnTop(context, { glyph, cx, cy, s: icon ? 0.3 : 0.27, z: 18 });
      return;
    }
    case 'load-balancer': {
      // Elastic Load Balancing: a disc that takes one stream in and fans it out to several targets.
      roundShadow(context, cx, cy, 0.54);
      cylinder(context, { cx, cy, r: 0.54, h: height, color, topColor });
      glyphOnTop(context, { glyph: 'fan', cx, cy, s: 0.32, z: height });
      return;
    }
    case 'cdn': {
      // CloudFront: a globe on a stand.
      roundShadow(context, cx, cy, 0.44);
      cylinder(context, { cx, cy, r: 0.3, h: 4, color: shade(color, 0.7), topColor: shade(color, 0.8) });
      const radius = 13.5;
      const center = p(0, 0, height - radius);
      const id = gradientId(context);
      extend(context, { x: center.x - radius, y: center.y - radius }, { x: center.x + radius, y: center.y + radius });
      const lines = {
        fill: 'none',
        stroke: GLYPH_COLOR,
        strokeOpacity: icon ? 0.75 : 0.5,
        strokeWidth: 1.1 * context.weight
      };
      push(
        context,
        <g key={key(context)}>
          <defs>
            <radialGradient id={id} cx="0.35" cy="0.3" r="0.9">
              <stop offset="0" stopColor={tint(color, 0.3)} />
              <stop offset="0.55" stopColor={color} />
              <stop offset="1" stopColor={shade(color, 0.5)} />
            </radialGradient>
          </defs>
          <circle cx={center.x} cy={center.y} r={radius} fill={`url(#${id})`} />
          <ellipse cx={center.x} cy={center.y} rx={radius * 0.45} ry={radius} {...lines} />
          <path d={`M ${round(center.x - radius)} ${round(center.y)} H ${round(center.x + radius)}`} {...lines} />
          {!icon && (
            <path
              d={`M ${round(center.x - radius * 0.86)} ${round(center.y - radius * 0.5)} H ${round(center.x + radius * 0.86)} M ${round(center.x - radius * 0.86)} ${round(center.y + radius * 0.5)} H ${round(center.x + radius * 0.86)}`}
              {...lines}
            />
          )}
        </g>
      );
      return;
    }
    case 'site': {
      // A server-rendered site: a block with its framework's mark on the lit face.
      squareShadow(context, cx, cy, 0.42);
      const blockHeight = height - 3;
      box(context, { cx, cy, sx: 0.4, h: blockHeight, color, top: topColor });
      if (glyph) {
        const inset = 0.08;
        glyphOnFace(context, {
          glyph,
          x: cx - 0.4,
          y0: cy + 0.4 - inset,
          y1: cy - 0.4 + inset,
          z0: blockHeight * 0.14,
          z1: blockHeight * 0.86
        });
      }
      return;
    }
    case 'nat': {
      // One slab per NAT gateway or instance, side by side.
      const count = icon ? 1 : Math.min(node.replicas?.min ?? 1, 3);
      const sx = count === 1 ? 0.4 : 0.26;
      const step = count === 1 ? 0 : count === 2 ? 0.3 : 0.4;
      const offsets = count === 1 ? [0] : count === 2 ? [-step, step] : [-step, 0, step];
      squareShadow(context, cx, cy, count === 1 ? 0.4 : 0.5);
      for (const offset of offsets) {
        const x = cx + offset;
        const y = cy - offset;
        const q = (dx: number, dy: number) => lift(t2s(x + dx, y + dy), height);
        box(context, { cx: x, cy: y, sx, h: height, color, top: topColor });
        const reach = sx * 0.65;
        lineOnTop(context, [q(-reach, 0), q(reach, 0)], count === 1 ? 2 : 1.6);
        lineOnTop(
          context,
          [q(reach * 0.35, reach * 0.55), q(reach, 0), q(reach * 0.35, -reach * 0.55)],
          count === 1 ? 2 : 1.6
        );
      }
      return;
    }
    case 'firewall': {
      // WAF: a wall across the flow, with brick courses on its visible face.
      squareShadow(context, cx, cy, 0.14, 0.6);
      box(context, { cx, cy, sx: 0.12, sy: 0.62, h: height, color, top: tint(color, 0.1) });
      const courses = icon ? 3 : 4;
      const mortar = shade(color, 0.45);
      for (let course = 1; course < courses; course++) {
        const z = (height * course) / courses;
        push(
          context,
          <line
            key={key(context)}
            x1={p(-0.12, 0.62, z).x}
            y1={p(-0.12, 0.62, z).y}
            x2={p(-0.12, -0.62, z).x}
            y2={p(-0.12, -0.62, z).y}
            stroke={mortar}
            strokeWidth={icon ? 2.6 : 1.2}
          />
        );
      }
      for (let course = 0; course < courses; course++) {
        const z = (height * course) / courses;
        const joints = course % 2 === 0 ? [0.31, -0.31] : [0];
        for (const dy of joints) {
          const from = p(-0.12, dy, z);
          const to = p(-0.12, dy, z + height / courses);
          push(
            context,
            <line
              key={key(context)}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke={mortar}
              strokeWidth={icon ? 2.2 : 1}
            />
          );
        }
      }
      return;
    }
    case 'user-pool': {
      // Cognito: a pool of users on a disc.
      roundShadow(context, cx, cy, 0.48);
      cylinder(context, { cx, cy, r: 0.48, h: 5, color, topColor });
      const people = tint(color, 0.78);
      figure(context, p(0.16, 0.2, 5), icon ? 10 : 9, tint(color, 0.55));
      figure(context, p(0.2, -0.16, 5), icon ? 10 : 9, tint(color, 0.55));
      figure(context, p(-0.14, -0.06, 5), height - 5, people);
      return;
    }
    case 'user': {
      roundShadow(context, cx, cy, 0.38);
      cylinder(context, { cx, cy, r: 0.38, h: 5, color: shade(color, 0.7) });
      const base = lift(t2s(cx, cy), 5);
      extend(context, { x: base.x - 13, y: base.y }, { x: base.x + 13, y: base.y - 38 });
      push(
        context,
        <g key={key(context)}>
          <path
            d={`M ${round(base.x - 13)} ${round(base.y - 2)} C ${round(base.x - 13)} ${round(base.y - 22)}, ${round(base.x + 13)} ${round(base.y - 22)}, ${round(base.x + 13)} ${round(base.y - 2)} Z`}
            fill={color}
          />
          <circle cx={base.x} cy={base.y - 29} r={8.5} fill={tint(color, 0.2)} />
        </g>
      );
      return;
    }
  }
};

const newContext = ({
  idBase,
  shadowFilterId,
  detail
}: {
  idBase: string;
  shadowFilterId: string;
  detail: ShapeDetail;
}): DrawContext => ({
  idBase,
  shadowFilterId,
  icon: detail === 'icon',
  weight: detail === 'icon' ? 1.7 : 1,
  parts: [],
  gradients: 0,
  bounds: { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }
});

/** Draws a node's body. Ids for gradients are scoped by `idBase`, so several diagrams can share a page. */
export function NodeShape({ node, idBase, shadowFilterId }: { node: IsoNode; idBase: string; shadowFilterId: string }) {
  const context = newContext({ idBase, shadowFilterId, detail: 'diagram' });
  drawShape(context, node);
  return <g data-iso-shape={node.shape}>{context.parts}</g>;
}

/**
 * Draws one shape at the origin tile in its icon form, and says what it covers on screen so the caller can fit a
 * view box to it. `ResourceShape` is the component; this is the drawing it shares with the diagram.
 */
export const drawShapeIcon = (
  node: Pick<IsoNode, 'shape' | 'category' | 'glyph'>,
  idBase: string
): { parts: ReactNode[]; bounds: Bounds } => {
  const context = newContext({ idBase, shadowFilterId: '', detail: 'icon' });
  drawShape(context, { ...node, id: idBase, label: '', tile: { x: 0, y: 0 }, connections: [] });
  return { parts: context.parts, bounds: context.bounds };
};

// ── Badges ── flat, screen-space pills drawn just above a shape. Under the Access layer its tag takes the place of
// the `public` mark and a load balancer's exposure, which say less about the same thing.

const Pill = ({
  x,
  y,
  text,
  fill,
  stroke: strokeColor
}: {
  x: number;
  y: number;
  text: string;
  fill: string;
  stroke: string;
}) => {
  const width = Math.max(18, text.length * 6 + 10);
  return (
    <g>
      <rect
        x={x - width / 2}
        y={y - 8.5}
        width={width}
        height={17}
        rx={8.5}
        fill={fill}
        stroke={strokeColor}
        strokeWidth={1.2}
      />
      <text
        x={x}
        y={y + 0.5}
        textAnchor="middle"
        dominantBaseline="central"
        fill="#F1F4F8"
        fontFamily={FONT}
        fontSize={10}
        fontWeight={700}
      >
        {text}
      </text>
    </g>
  );
};

const ACCESS_TAG_STYLE = {
  exposed: { fill: '#C9363C', stroke: '#F06A6F', text: '#FFFFFF' },
  public: { fill: '#10202B', stroke: '#6FB6D9', text: '#DDF1FB' },
  limited: { fill: '#0B0D12', stroke: '#566173', text: '#C3CCD8' },
  closed: { fill: '#0B0D12', stroke: '#566173', text: '#C3CCD8' },
  unknown: { fill: '#0B0D12', stroke: '#566173', text: '#C3CCD8' }
} as const;

/** The icon that leads a tag: a globe, a padlock or a question mark, centred on (x, y). */
export const AccessIcon = ({
  reach,
  x,
  y,
  color
}: {
  reach: IsoNodeAccess['reach'];
  x: number;
  y: number;
  color: string;
}) => {
  if (reach === 'unknown') {
    return (
      <g data-iso-kind="access-icon-unknown">
        <circle cx={x} cy={y} r={4.6} stroke={color} strokeWidth={1.1} fill="none" />
        <text
          x={x}
          y={y + 0.5}
          textAnchor="middle"
          dominantBaseline="central"
          fill={color}
          fontFamily={FONT}
          fontSize={7.5}
          fontWeight={700}
        >
          ?
        </text>
      </g>
    );
  }
  if (reach === 'limited' || reach === 'closed') {
    return (
      <g data-iso-kind="access-icon-padlock">
        <path
          d={`M${x - 2.6} ${y - 1} v-2.2 a2.6 2.6 0 0 1 5.2 0 v2.2`}
          stroke={color}
          strokeWidth={1.3}
          fill="none"
          strokeLinecap="round"
        />
        <rect x={x - 4} y={y - 1} width={8} height={6} rx={1.4} fill={color} />
      </g>
    );
  }
  return (
    <g data-iso-kind="access-icon-globe" stroke={color} strokeWidth={1.1} fill="none">
      <circle cx={x} cy={y} r={4.6} />
      <ellipse cx={x} cy={y} rx={2} ry={4.6} />
      <path d={`M${x - 4.6} ${y} h9.2`} />
    </g>
  );
};

/**
 * The Access layer's tag: a globe when the internet can reach the node, a padlock when it cannot, a question mark when
 * the template cannot say, then who can.
 */
const AccessTag = ({ access }: { access: IsoNodeAccess }) => {
  const style = ACCESS_TAG_STYLE[access.reach];
  const { x, y } = t2s(access.tile.x, access.tile.y);
  const width = getAccessTagWidthPx(access.text);
  const left = x - width / 2;
  const iconX = left + 12;
  return (
    <g data-iso-kind="access-tag" data-iso-reach={access.reach}>
      <rect
        x={left}
        y={y - ACCESS_TAG_HEIGHT_PX / 2}
        width={width}
        height={ACCESS_TAG_HEIGHT_PX}
        rx={ACCESS_TAG_HEIGHT_PX / 2}
        fill={style.fill}
        stroke={style.stroke}
        strokeWidth={1.2}
      />
      <AccessIcon reach={access.reach} x={iconX} y={y} color={style.text} />
      <text
        x={left + ACCESS_TAG_TEXT_START_PX}
        y={y + 0.5}
        textAnchor="start"
        dominantBaseline="central"
        fill={style.text}
        fontFamily={FONT}
        fontSize={10.5}
        fontWeight={700}
      >
        {access.text}
      </text>
    </g>
  );
};

/**
 * A data store its configuration opens to the internet: a globe, as on the Access layer's tags, and "public", in the
 * amber of an internet-facing load balancer. It is a notice, not an error: the default for a new app's database, whose
 * password and TLS keep it closed to anyone without them. The Access layer's red tag is for a deployed stage whose
 * security groups really let the internet in.
 */
const PublicBadge = ({ x, y }: { x: number; y: number }) => {
  const width = 56;
  const left = x - width / 2;
  return (
    <g data-iso-kind="public-badge">
      <rect x={left} y={y - 8.5} width={width} height={17} rx={8.5} fill="#3A2A0C" stroke="#E8B03A" strokeWidth={1.2} />
      <AccessIcon reach="public" x={left + 10.5} y={y} color="#F5D58A" />
      <text
        x={left + 19}
        y={y + 0.5}
        textAnchor="start"
        dominantBaseline="central"
        fill="#F1F4F8"
        fontFamily={FONT}
        fontSize={10}
        fontWeight={700}
      >
        public
      </text>
    </g>
  );
};

export function NodeBadges({ node }: { node: IsoNode }) {
  const center = t2s(node.tile.x, node.tile.y);
  const badgeY = center.y - SHAPE_HEIGHT_PX[node.shape] - BADGE_OFFSET_PX;
  const replicaText = getReplicaBadgeText(node);
  const color = CATEGORY_COLORS[node.category];
  return (
    <>
      {replicaText && node.memberCount ? (
        <g data-iso-kind="group-count">
          <Pill
            x={center.x + REPLICA_BADGE_SHIFT_PX}
            y={badgeY}
            text={replicaText}
            fill={shade(color, 0.7)}
            stroke={tint(color, 0.3)}
          />
        </g>
      ) : (
        replicaText && (
          <g data-iso-kind="replica-badge">
            <Pill x={center.x + REPLICA_BADGE_SHIFT_PX} y={badgeY} text={replicaText} fill="#0B0D12" stroke={color} />
          </g>
        )
      )}
      {node.access && <AccessTag access={node.access} />}
      {node.isPublic && !node.access && <PublicBadge x={center.x - 32} y={badgeY} />}
      {node.exposure && !node.isPublic && !node.access && (
        <g data-iso-kind="exposure-badge" data-iso-exposure={node.exposure}>
          <Pill
            x={center.x - (node.exposure === 'internal' ? 22 : 34)}
            y={badgeY}
            text={EXPOSURE_BADGE_TEXT[node.exposure]}
            fill={node.exposure === 'internal' ? '#0B0D12' : '#3A2A0C'}
            stroke={node.exposure === 'internal' ? '#8E9AAB' : '#E8B03A'}
          />
        </g>
      )}
    </>
  );
}
