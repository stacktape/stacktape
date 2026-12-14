import { createHighlighter, type DecorationItem, type ThemeRegistration } from 'shiki';
import catppuccinMocha from 'shiki/themes/catppuccin-mocha.mjs';

// Code stands upright, as on stacktape.com: the theme's italic functions, classes, types and parameters look ornamental
// in Geist Mono. Only comments keep their italics.
const theme = 'stacktape-docs';
const isComment = (scope: string | string[] | undefined) => [scope ?? []].flat().includes('comment');
const uprightTheme = (): ThemeRegistration => {
  // A copy the loop may edit; the theme's own rules are typed read-only.
  const tokenColors: { scope?: string | string[]; settings: { fontStyle?: string } }[] = structuredClone(
    catppuccinMocha.tokenColors ?? []
  );
  for (const { scope, settings } of tokenColors) {
    if (settings.fontStyle?.includes('italic') && !isComment(scope)) {
      settings.fontStyle = settings.fontStyle.replace('italic', '').trim();
    }
  }
  return { ...catppuccinMocha, name: theme, tokenColors };
};
const createHighlighterForDocs = () =>
  createHighlighter({
    themes: [uprightTheme()],
    langs: [
      'typescript',
      'tsx',
      'javascript',
      'jsx',
      'json',
      'jsonc',
      'yaml',
      'bash',
      'dockerfile',
      'toml',
      'python',
      'sql',
      'powershell',
      'graphql'
    ]
  });
let highlighter: ReturnType<typeof createHighlighterForDocs> | undefined;

export const normalizeLanguage = (lang?: string | null) => {
  const normalized = (lang || 'text').toLowerCase();
  if (normalized === 'yml') return 'yaml';
  if (normalized === 'shell' || normalized === 'sh') return 'bash';
  if (normalized === 'ts') return 'typescript';
  if (normalized === 'js') return 'javascript';
  return normalized;
};

const leadingIndent = (line: string): string => {
  const m = line.match(/^[ \t]*/);
  return m ? m[0] : '';
};

const commonIndentPrefix = (lines: string[]) => {
  const indents = lines.filter((line) => line.trim().length > 0).map(leadingIndent);
  if (indents.length === 0) return '';
  let prefix = indents[0];
  for (const indent of indents.slice(1)) {
    while (prefix && !indent.startsWith(prefix)) {
      prefix = prefix.slice(0, -1);
    }
  }
  return prefix;
};

const stripQuotedText = (line: string) =>
  line
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, '``');

const countChars = (value: string, chars: string) => {
  let count = 0;
  for (const char of value) {
    if (chars.includes(char)) count += 1;
  }
  return count;
};

const formatTypescriptConfigSnippet = (code: string) => {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const firstContentLine = lines.find((line) => line.trim().length > 0);
  const baseIndent = firstContentLine ? leadingIndent(firstContentLine) : '';
  let indentLevel = 0;

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '';

      const codeOnly = stripQuotedText(trimmed).replace(/\/\/.*$/, '');
      const leadingCloseCount = countChars(codeOnly.match(/^[}\]]+/)?.[0] || '', '}]');
      const lineIndentLevel = Math.max(0, indentLevel - leadingCloseCount);
      const formattedLine = `${baseIndent}${'  '.repeat(lineIndentLevel)}${trimmed}`;

      const opens = countChars(codeOnly, '{[');
      const closes = countChars(codeOnly, '}]');
      indentLevel = Math.max(0, indentLevel + opens - closes);
      return formattedLine;
    })
    .join('\n');
};

// Both "# [!code focus-start]" blocks and trailing "// [!code highlight:3]" ranges
// address source lines. Retain the full program for type resolution, validation and copy.
const marker = /[ \t]*(?:#|\/\/)\s*\[!code\s+(focus|highlight)(?:-(start|end))?(?::(\d+))?\s*\]/g;

export const prepareCode = (code: string, formatConfig = false) => {
  const source = formatConfig ? formatTypescriptConfigSnippet(code) : code;
  const lines: { text: string; focus: boolean; highlight: boolean }[] = [];
  const active = { focus: false, highlight: false };
  const through = { focus: -1, highlight: -1 };
  let collapsed = false;

  source
    .replace(/\r\n/g, '\n')
    .split('\n')
    .forEach((input, index) => {
      // Older YAML examples use standalone stp-focus and stp-end-focus comments.
      const raw = input.replace(/^\s*# stp-(end-)?focus\s*$/, (_, end) =>
        end ? '# [!code focus-end]' : '# [!code focus-start]'
      );
      const line = {
        text: raw,
        focus: active.focus || index <= through.focus,
        highlight: active.highlight || index <= through.highlight
      };
      line.text = raw.replace(marker, (_, kind: 'focus' | 'highlight', boundary, count) => {
        if (kind === 'focus') collapsed = true;
        if (boundary) active[kind] = boundary === 'start';
        else {
          line[kind] = true;
          through[kind] = index + Number(count || 1) - 1;
        }
        return '';
      });
      if (line.text === raw || line.text.trim()) lines.push(line);
    });
  if (lines.at(-1)?.text === '') lines.pop();

  const visible: { text: string; highlight: boolean; placeholder?: boolean }[] = [];
  const displayedLine = new Map<number, number>();
  let gap = false;
  lines.forEach((line, index) => {
    if (collapsed && !line.focus) {
      gap = true;
      return;
    }
    if (gap && visible.length)
      visible.push({ text: `${leadingIndent(line.text)}...`, highlight: false, placeholder: true });
    gap = false;
    displayedLine.set(index, visible.length);
    visible.push(line);
  });
  const indent = collapsed ? commonIndentPrefix(visible.map((line) => line.text)) : '';
  return {
    code: lines.map((line) => line.text).join('\n'),
    display: visible.map(({ text }) => (text.startsWith(indent) ? text.slice(indent.length) : text)).join('\n'),
    displayedLine,
    indent: indent.length,
    visible
  };
};

export type PreparedCode = ReturnType<typeof prepareCode>;

export const highlightCode = async (source: PreparedCode, lang: string, decorations: DecorationItem[] = []) => {
  const shiki = await (highlighter ??= createHighlighterForDocs());
  return shiki.codeToHtml(source.display, {
    lang: shiki.getLoadedLanguages().find((name) => name === lang) ?? 'text',
    theme,
    decorations,
    tabindex: false,
    transformers: [
      {
        line(node, line) {
          const state = source.visible[line - 1];
          if (state?.highlight) this.addClassToHast(node, 'stacktape-highlighted-line');
          if (state?.placeholder) this.addClassToHast(node, 'stacktape-focus-placeholder-line');
        },
        // Block-level lines already create newlines when a reader selects and copies text.
        code(node) {
          node.children = node.children.filter((child) => child.type !== 'text');
        }
      }
    ]
  });
};
