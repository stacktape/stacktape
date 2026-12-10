/**
 * Build-time highlighting for the blog's MDX code blocks. Astro's own Shiki pass runs these transformers, so the page
 * ships highlighted HTML and no highlighter.
 *
 * A fence can carry `title="stacktape.config.ts"` and `{2,4-6}` in its meta, and `// [!code ++]`, `// [!code --]` or
 * `// [!code highlight]` at the end of a line (in the language's own comment syntax). In bash blocks, lines starting
 * with `$ ` are commands and every other line is output: the copy button copies only the commands.
 */
import { transformerMetaHighlight, transformerNotationDiff, transformerNotationHighlight } from '@shikijs/transformers';
import type { Element, ElementContent } from 'hast';
import type { ShikiTransformer } from 'shiki';
import { COPY_ICON } from '../brand/copy-command.ts';

const LABELS: Record<string, string> = {
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TypeScript',
  js: 'JavaScript',
  javascript: 'JavaScript',
  yaml: 'YAML',
  yml: 'YAML',
  bash: 'Terminal',
  sh: 'Terminal',
  shell: 'Terminal',
  json: 'JSON',
  diff: 'Diff',
  python: 'Python',
  py: 'Python',
  dockerfile: 'Dockerfile',
  docker: 'Dockerfile'
};
const SHELLS = new Set(['bash', 'sh', 'shell']);
/** Where Shiki keeps a fence's meta string (`title="…" {1,3}`), as Astro passes it. */
const RAW_META = '__raw';
const TITLE = /(?:^|\s)title=(?:"([^"]*)"|'([^']*)')/;

const element = (tagName: string, properties: Element['properties'], children: ElementContent[] = []): Element => ({
  type: 'element',
  tagName,
  properties,
  children
});

const textOf = (node: ElementContent): string =>
  node.type === 'text' ? node.value : node.type === 'element' ? node.children.map(textOf).join('') : '';

const addClass = (node: Element, name: string) => {
  const current = node.properties.class;
  node.properties.class = [...(Array.isArray(current) ? current : current ? [String(current)] : []), name].join(' ');
};

const copyButton = () =>
  element('button', { type: 'button', class: 'code__copy', 'aria-label': 'Copy code', 'data-copy': '' }, [
    element(
      'svg',
      {
        viewBox: '0 0 24 24',
        width: '16',
        height: '16',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.6',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true'
      },
      [element('path', { d: COPY_ICON.idle })]
    )
  ]);

/** The frame around every block: a bar with the file name (or the language) and the copy button. */
const codeFrame = (): ShikiTransformer => ({
  name: 'stacktape:code-frame',
  line(node) {
    const lang = this.options.lang;
    const text = textOf(node);
    if (lang === 'diff') {
      if (text.startsWith('+')) addClass(node, 'diff add');
      else if (text.startsWith('-')) addClass(node, 'diff remove');
    } else if (SHELLS.has(lang)) {
      addClass(node, text.startsWith('$ ') ? 'command' : 'output');
    }
  },
  root(root) {
    const pre = root.children.find((child): child is Element => child.type === 'element' && child.tagName === 'pre');
    if (!pre) return;
    const lang = this.options.lang;
    const match = TITLE.exec(String(this.options.meta?.[RAW_META] ?? ''));
    const title = match?.[1] ?? match?.[2];
    const label = title ?? LABELS[lang] ?? (lang === 'plaintext' || lang === 'text' ? '' : lang);
    root.children = [
      element('div', { class: 'code', 'data-lang': lang }, [
        element('div', { class: 'code__bar' }, [
          element('span', { class: title ? 'code__title code__title--file' : 'code__title' }, [
            { type: 'text', value: label }
          ]),
          copyButton()
        ]),
        pre
      ])
    ];
  }
});

/** The code theme of the blog. The social code cards (`media/scripts/code-card.ts`) use it too. */
export const BLOG_CODE_THEME = 'vitesse-dark';

export const blogShikiConfig = {
  theme: BLOG_CODE_THEME,
  langs: ['ts', 'yaml', 'bash', 'json', 'diff', 'python', 'dockerfile'],
  transformers: [transformerMetaHighlight(), transformerNotationHighlight(), transformerNotationDiff(), codeFrame()]
};
