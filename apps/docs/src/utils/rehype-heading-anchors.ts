import { rehypeHeadingIds } from '@astrojs/markdown-remark';
import { visit } from 'unist-util-visit';
import type { AstNode, AstParent } from './ast';

const LINKED_HEADINGS = new Set(['h2', 'h3', 'h4']);

/**
 * Gives every section heading a link to itself, drawn by `.heading-anchor` in global.css as a `#` beside the heading on
 * hover and focus.
 *
 * Astro assigns heading ids after the configured rehype plugins, so this plugin runs Astro's own id step first. That
 * step keeps an id that is already a string, so the ids, and the headings Astro collects for the table of contents,
 * come out the same as without this plugin. The link has no text node, so it adds nothing to a heading's text.
 */
export function rehypeHeadingAnchors() {
  // Astro's plugin is typed against the full hast tree; this plugin passes its tree and vfile through untouched.
  const assignIds = rehypeHeadingIds() as unknown as (tree: AstNode, file: unknown) => void;
  return (tree: AstNode, file: unknown) => {
    assignIds(tree, file);
    visit(tree, 'element', (node: AstNode) => {
      if (typeof node.tagName !== 'string' || !LINKED_HEADINGS.has(node.tagName)) return;
      const id = (node.properties as Record<string, unknown> | undefined)?.id;
      if (typeof id !== 'string' || id === '') return;
      (node as AstParent).children.push({
        type: 'element',
        tagName: 'a',
        properties: { className: ['heading-anchor'], href: `#${id}`, ariaLabel: 'Link to this section' },
        children: []
      });
    });
  };
}
