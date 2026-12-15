import type { StacktapeConfig } from '@stacktape/config';
import { IsometricDiagram, type IsometricDiagramProps } from '@stacktape/ui-react/isometric-diagram';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/*
 * The isometric diagram the init wizard and the Console draw, rendered once at build time for a docs picture. Only the
 * diagram's SVG is kept, so the page ships no script for it, and every name in it is real text.
 *
 * A picture draws it twice, at two text sizes, and shows one of them by its width (`Isometric.astro`): a phone shows
 * the picture at about two thirds of its size, so its copy has larger names.
 */

/** The diagram's canvas: the first `<svg>` and everything up to its own closing tag. */
const canvasOf = (html: string) => {
  const start = html.indexOf('<svg');
  let depth = 0;
  for (const match of html.slice(start).matchAll(/<svg\b|<\/svg>/g)) {
    depth += match[0] === '</svg>' ? -1 : 1;
    if (depth === 0) return html.slice(start, start + match.index + match[0].length);
  }
  throw new Error('The isometric diagram rendered no complete <svg>');
};

export type IsometricOptions = {
  config: StacktapeConfig;
  /** What the diagram shows, for the SVG's own label. */
  label: string;
  /** Unique on the page: it prefixes the IDs of the diagram's markers and filters. */
  id: string;
  /** Draw the Infrastructure layer (HTTP API, VPC, subnets) that Stacktape adds. */
  infrastructure?: boolean;
  resourceTitles?: IsometricDiagramProps['resourceTitles'];
};

/**
 * The diagram's SVG at one text scale, with `className` on its root. The renderer sizes and pans its canvas inside the
 * Console's frame; here the SVG scales with the picture instead.
 */
export const drawIsometric = (
  { config, label, id, infrastructure = false, resourceTitles }: IsometricOptions,
  textScale: number,
  className: string
) =>
  canvasOf(
    renderToStaticMarkup(
      createElement(IsometricDiagram, {
        config,
        ariaLabel: label,
        // Light moves along the links; `Figure` stops it for readers who ask for less motion.
        animateConnectors: true,
        hint: '',
        framePadding: 10,
        layerChoices: infrastructure ? ['infrastructure'] : [],
        layers: { infrastructure, access: false },
        resourceTitles,
        textScale
      }),
      { identifierPrefix: `${id}-${textScale}-` }
    )
  )
    .replace(/ style="[^"]*"/, '')
    .replace('class="stp-diagram__canvas"', `class="${className}"`);
