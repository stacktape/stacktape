import { encode } from 'html-entities';
import { Marked } from 'marked';
import type { DecorationItem } from 'shiki';
import { createTwoslasher } from 'twoslash';
import { convertYamlToTypescript } from '../utils/yaml-to-typescript.ts';
import { highlightCode, normalizeLanguage, prepareCode, type PreparedCode } from './highlight-code.ts';
import { loadTwoslashFsMap, TWOSLASH_COMPILER_OPTIONS } from './twoslash-types.ts';
import { computeYamlHovers } from './yaml-hover.ts';

type CodeTab = { label: string; lang: string; code: string };
export type CodeBlockProps = {
  tabs?: CodeTab[];
  code?: string;
  codeBase64?: string;
  lang?: string | null;
  intellisense?: boolean;
  configExample?: 'complete' | 'fragment';
  /** On a page without a table of contents, the block takes that column too, for long lines (`.stp-wide`). */
  wide?: boolean;
  stacktapeConfig?: boolean;
  typescript?: string;
};

const getTabs = (props: CodeBlockProps): CodeTab[] => {
  if (props.tabs?.length) return props.tabs;
  const code = props.code ?? Buffer.from(props.codeBase64 ?? '', 'base64').toString('utf8');
  const lang = normalizeLanguage(props.lang);
  const ts =
    props.typescript ||
    (lang === 'yaml' && (props.intellisense || props.stacktapeConfig) && convertYamlToTypescript(code));
  const tab = { code, lang, label: lang === 'yaml' ? 'YAML' : '' };
  return ts ? [{ code: ts, lang: 'typescript', label: 'TypeScript' }, tab] : [tab];
};

// Only the build checks diagnostics. Twoslash reuses a single language service across examples.
let twoslasher: Promise<ReturnType<typeof createTwoslasher>> | undefined;
const typescriptHovers = async (code: string, lang: string) => {
  twoslasher ??= loadTwoslashFsMap().then((fsMap) =>
    createTwoslasher({
      fsMap,
      compilerOptions: TWOSLASH_COMPILER_OPTIONS,
      handbookOptions: { noErrors: true, noErrorValidation: true, keepNotations: true }
    })
  );
  return (await twoslasher)(code, lang).hovers;
};

const markdown = new Marked({
  renderer: {
    html: ({ text }) => encode(text),
    image: ({ text }) => encode(text),
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return /^(https?:\/\/|\/|#)/i.test(href)
        ? `<a href="${encode(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
        : label;
    }
  }
});

type Hover = { line: number; character: number; length: number; docs?: string; text?: string };

const decorate = (source: PreparedCode, hovers: Hover[]) => {
  const popups = new Map<string, number>();
  const decorations: DecorationItem[] = [];
  for (const hover of hovers) {
    const line = source.displayedLine.get(hover.line);
    if (line === undefined) continue;
    const character = hover.character - source.indent;
    const html = hover.docs ? markdown.parse(hover.docs, { async: false }) : `<code>${encode(hover.text ?? '')}</code>`;
    if (!popups.has(html)) popups.set(html, popups.size);
    decorations.push({
      start: { line, character },
      end: { line, character: character + hover.length },
      properties: { class: 'twoslash-hover', 'data-hover': popups.get(html), tabindex: decorations.length ? -1 : 0 }
    });
  }
  return { decorations, popups: [...popups.keys()] };
};

export const renderCodeTabs = (props: CodeBlockProps) =>
  Promise.all(
    getTabs(props).map(async (tab) => {
      const lang = normalizeLanguage(tab.lang || props.lang);
      const typed =
        (props.intellisense || props.stacktapeConfig) && ['typescript', 'tsx', 'javascript', 'jsx'].includes(lang);
      const source = prepareCode(
        tab.code,
        typed && tab.code.includes('defineConfig') && /from\s+['"]stacktape['"]/.test(tab.code)
      );
      const hovers = typed
        ? await typescriptHovers(source.code, lang)
        : (props.intellisense || props.stacktapeConfig) && lang === 'yaml'
          ? await computeYamlHovers(source.code)
          : [];
      const { decorations, popups } = decorate(source, hovers);
      return {
        label: tab.label === 'stacktape.ts' ? 'TypeScript' : tab.label,
        lang,
        code: source.code.trim(),
        html: await highlightCode(source, lang, decorations),
        popups
      };
    })
  );
