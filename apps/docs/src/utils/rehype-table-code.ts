import { visit } from 'unist-util-visit';
import type { AstNode } from './ast';

/**
 * Code in a table cell wraps between its words, never inside one: an error message may take three lines, but
 * `--profile` must not break after its dashes. Each word becomes a span that the stylesheet keeps on one line.
 */
export function rehypeTableCode() {
  return (tree: AstNode) => {
    visit(tree, 'element', (cell: AstNode) => {
      if (cell.tagName !== 'td' && cell.tagName !== 'th') return;
      visit(cell, 'element', (code: AstNode) => {
        const [text, ...rest] = (code.children as AstNode[] | undefined) ?? [];
        if (code.tagName !== 'code' || rest.length || text?.type !== 'text') return;
        code.children = String(text.value)
          .split(/( +)/)
          .filter(Boolean)
          .map((part) =>
            part.trim()
              ? { type: 'element', tagName: 'span', properties: {}, children: [{ type: 'text', value: part }] }
              : { type: 'text', value: part }
          );
      });
    });
  };
}
