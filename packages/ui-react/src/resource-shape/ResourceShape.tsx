import type { CSSProperties } from 'react';
import { useId } from 'react';
import { getNodeAppearance } from '../isometric-diagram/node-appearance.js';
import { drawShapeIcon } from '../isometric-diagram/node-shapes.js';

/** Room left around the drawing, as a share of the icon's side. */
const PADDING = 0.04;

/**
 * A resource's isometric shape at icon size: the same object the configuration diagram draws for it, in its small form
 * (one copy, no shadow, thicker strokes), fitted to a square. Use it beside a resource's name where the diagram is on
 * the same screen or one step away, so a row and its node read as the same thing. It loads the shape drawing only, not
 * the diagram, its layout or its stylesheet.
 */
export function ResourceShape({
  resourceType,
  size,
  label,
  className,
  style
}: {
  /** A Stacktape resource type (`relational-database`) or one the diagram draws (`cloudfront`). */
  resourceType: string;
  size: number;
  /** Read out instead of hiding the icon; leave it out when the name stands beside it. */
  label?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const idBase = `stp-shape-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const { shape, category, glyph } = getNodeAppearance(resourceType);
  const { parts, bounds } = drawShapeIcon({ shape, category, glyph }, idBase);
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  const side = Math.max(width, height) / (1 - 2 * PADDING);
  const x = bounds.minX + width / 2 - side / 2;
  const y = bounds.minY + height / 2 - side / 2;
  const box = [x, y, side, side].map((value) => Math.round(value * 100) / 100).join(' ');
  return (
    <svg
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={className}
      data-resource-shape={shape}
      focusable="false"
      height={size}
      role={label ? 'img' : undefined}
      style={{ flex: 'none', ...style }}
      viewBox={box}
      width={size}
    >
      {parts}
    </svg>
  );
}
