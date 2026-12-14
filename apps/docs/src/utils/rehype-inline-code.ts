import { visit } from 'unist-util-visit';
import type { AstNode } from './ast';

/** A word longer than this may still break, so a long path or address never runs out of a phone's column. */
const LONGEST_UNBROKEN = 32;

/**
 * Inline code wraps between its words, never inside one: an error message may take three lines, but `--profile` must
 * not break after its dashes. Each word becomes a span that the stylesheet keeps on one line.
 */
export function rehypeInlineCode() {
  return (tree: AstNode) => {
    visit(tree, 'element', (code: AstNode, _index, parent?: AstNode) => {
      if (code.tagName !== 'code' || parent?.tagName === 'pre') return;
      const [text, ...rest] = (code.children as AstNode[] | undefined) ?? [];
      if (rest.length || text?.type !== 'text') return;
      code.children = String(text.value)
        .split(/( +)/)
        .filter(Boolean)
        .map((part) =>
          part.trim() && part.length <= LONGEST_UNBROKEN
            ? { type: 'element', tagName: 'span', properties: {}, children: [{ type: 'text', value: part }] }
            : { type: 'text', value: part }
        );
    });
  };
}
