import { visit } from 'unist-util-visit';
import type { AstNode, AstParent } from './ast';

/**
 * Convert every fenced/indented code block (`code` mdast node) into a `<CodeBlock>` MDX element so
 * the docs build highlights it with the same renderer as explicit examples.
 *
 * The verbatim source is passed base64-encoded in a `codeBase64` attribute — this sidesteps every
 * JSX-attribute escaping pitfall (quotes, backticks, newlines) and preserves the code byte-for-byte.
 * The renderer decodes it. A `terminal` block becomes a `<Terminal>` window instead (`infographics/kit/Terminal.astro`),
 * with the `title` written after its language. Explicit `<CodeBlock tabs={[...]}>` authoring is untouched (no `code` node).
 */
export function remarkCodeToComponent() {
  return (tree: AstNode) => {
    visit(tree, 'code', (node: AstNode, index: number | undefined, parent: AstParent | undefined) => {
      if (!parent || typeof index !== 'number') return;
      const code = typeof node.value === 'string' ? node.value : '';
      const meta = typeof node.meta === 'string' ? node.meta : '';

      const codeBase64: AstNode = {
        type: 'mdxJsxAttribute',
        name: 'codeBase64',
        value: Buffer.from(code, 'utf-8').toString('base64')
      };
      if (node.lang === 'terminal') {
        const title = meta.match(/(?:^|\s)title="([^"]+)"/)?.[1];
        const attributes = title
          ? [codeBase64, { type: 'mdxJsxAttribute', name: 'title', value: title }]
          : [codeBase64];
        parent.children[index] = { type: 'mdxJsxFlowElement', name: 'Terminal', attributes, children: [] };
        return;
      }

      const attributes: AstNode[] = [{ type: 'mdxJsxAttribute', name: 'lang', value: node.lang || 'text' }, codeBase64];
      if (meta) {
        const example = meta.match(/(?:^|\s)configExample=["']?(\w+)/)?.[1];
        if (example) attributes.push({ type: 'mdxJsxAttribute', name: 'configExample', value: example });
      }

      parent.children[index] = {
        type: 'mdxJsxFlowElement',
        name: 'CodeBlock',
        attributes,
        children: []
      };
    });
  };
}
