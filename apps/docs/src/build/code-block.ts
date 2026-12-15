import { encode } from 'html-entities';
import { Marked } from 'marked';
import type { DecorationItem } from 'shiki';
import { createTwoslasher } from 'twoslash';
import { configExampleToYaml, isConfigExample } from './config-yaml.ts';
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
  /** A config YAML cannot express. Every other config example gets a YAML tab. */
  typescriptOnly?: boolean;
};

/** Adds the YAML version of a TypeScript config. An example with its own second tab keeps the tabs it has. */
const withYaml = (tabs: CodeTab[], { typescriptOnly, intellisense, configExample }: CodeBlockProps): CodeTab[] => {
  const [tab] = tabs;
  // The v3 archive's examples have no editor support: this version's classes cannot run them.
  if (tabs.length !== 1 || !(intellisense || configExample === 'complete') || !isConfigExample(tab.code)) return tabs;
  if (typescriptOnly) return [{ ...tab, label: 'TypeScript only' }];
  try {
    return [
      { ...tab, label: 'TypeScript' },
      { label: 'YAML', lang: 'yaml', code: configExampleToYaml(prepareCode(tab.code).code) }
    ];
  } catch (error) {
    throw new Error(
      `This config example has no YAML version: ${(error as Error).message}. Change the example, or add \`typescriptOnly\` to its <CodeBlock>.\n${tab.code}`,
      { cause: error }
    );
  }
};

const getTabs = (props: CodeBlockProps): CodeTab[] => {
  if (props.tabs?.length) return withYaml(props.tabs, props);
  const code = props.code ?? Buffer.from(props.codeBase64 ?? '', 'base64').toString('utf8');
  const lang = normalizeLanguage(props.lang);
  const ts =
    props.typescript ||
    (lang === 'yaml' && (props.intellisense || props.stacktapeConfig) && convertYamlToTypescript(code));
  const tab = { code, lang, label: lang === 'yaml' ? 'YAML' : '' };
  if (lang === 'typescript') return withYaml([tab], props);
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

// The config's JSDoc gives each property an example in YAML and one in TypeScript. A hover shows only the one in its
// block's language; the source comments keep both for editors and the API reference.
const otherExample = { typescript: 'YAML', yaml: 'TypeScript' } as const;
const exampleFor = (docs: string, lang: string) => {
  const other = otherExample[lang as keyof typeof otherExample];
  if (!other) return docs;
  return docs
    .replace(
      new RegExp(String.raw`\*\*Example \(${other}\):\*\*\s*\n\s*(\x60{3,})[^\n]*\n[\s\S]*?\n\s*\1[ \t]*(?:\n|$)`, 'g'),
      ''
    )
    .replace(/\*\*Example \((?:TypeScript|YAML)\):\*\*/g, '**Example:**')
    .trim();
};

const decorate = (source: PreparedCode, hovers: Hover[], lang: string) => {
  const popups = new Map<string, number>();
  const decorations: DecorationItem[] = [];
  for (const hover of hovers) {
    const line = source.displayedLine.get(hover.line);
    if (line === undefined) continue;
    const character = hover.character - source.indent;
    const html = hover.docs
      ? markdown.parse(exampleFor(hover.docs, lang), { async: false })
      : `<code>${encode(hover.text ?? '')}</code>`;
    if (!popups.has(html)) popups.set(html, popups.size);
    decorations.push({
      start: { line, character },
      end: { line, character: character + hover.length },
      // Only a name with documentation is underlined. A local name (`isProd`, `mainDb`) still shows its type on hover,
      // but an underline under every identifier would hide the ones worth reading.
      properties: {
        class: hover.docs ? 'twoslash-hover' : 'twoslash-hover twoslash-hover--type',
        'data-hover': popups.get(html),
        tabindex: decorations.length ? -1 : 0
      }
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
      const source = prepareCode(tab.code);
      const hovers = typed
        ? await typescriptHovers(source.code, lang)
        : (props.intellisense || props.stacktapeConfig) && lang === 'yaml'
          ? await computeYamlHovers(source.code)
          : [];
      const { decorations, popups } = decorate(source, hovers, lang === 'yaml' ? 'yaml' : 'typescript');
      return {
        label: tab.label,
        lang,
        code: source.code.trim(),
        html: await highlightCode(source, lang, decorations),
        popups
      };
    })
  );

export type CommandShell = 'unix' | 'powershell';
export type CommandTab = { label: string; command: string; shell: CommandShell };

const SHELLS: Record<string, CommandShell> = {
  bash: 'unix',
  zsh: 'unix',
  powershell: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell'
};

/** A line of a script rather than of a command someone types: control flow, a function, a here-document. */
const SCRIPT_LINE =
  /^\s*(?:if|then|elif|else|fi|for|while|until|do|done|case|esac|function)\b|^\s*[{}]\s*$|<<|\)\s*\{\s*$/;

const dedent = (code: string) => {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const indents = lines.filter((line) => line.trim()).map((line) => /^[ \t]*/.exec(line)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return lines
    .map((line) => line.slice(cut).trimEnd())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
};

/**
 * The example's tabs as commands a reader types, when every tab is one: shell lines, each a command, a comment or the
 * continuation of the line before it. Those are drawn as the Console draws a command (`@stacktape/ui-react`
 * `CommandLine`), with a prompt; a script, an annotated or a typed example stays a highlighted code block.
 */
export const commandTabs = (props: CodeBlockProps): CommandTab[] | undefined => {
  if (props.intellisense || props.stacktapeConfig) return undefined;
  const tabs: CommandTab[] = [];
  for (const tab of getTabs(props)) {
    const shell = SHELLS[normalizeLanguage(tab.lang || props.lang)];
    const command = dedent(tab.code);
    if (!shell || !command || command.includes('[!code')) return undefined;
    const lines = command.split('\n');
    const typed = lines.every(
      (line, index) => !SCRIPT_LINE.test(line) && (!/^\s/.test(line) || (lines[index - 1]?.endsWith('\\') ?? false))
    );
    if (!typed) return undefined;
    tabs.push({ label: tab.label, command, shell });
  }
  return tabs;
};
