// Renders a code snippet as a PNG card for social posts, in the same frame as the terminal recordings.
//
//   node media/scripts/code-card.ts <snippet> [--lang ts] [--title stacktape.ts] [--highlight 3-5,8] [--size 16x9|4x5|all]
//
// Writes out/code-cards/<snippet name>-16x9.png (1600×900) and/or -4x5.png (1080×1350). The language defaults to the
// snippet's extension; snippets may end in `.txt` (`stacktape-config.ts.txt`) so workspace linters skip them.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { codeToHtml } from 'shiki';
import { BLOG_CODE_THEME } from '../../src/blog/shiki.ts';
import { colors, terminal } from './look.ts';
import { assertTools } from './tools.ts';

const MEDIA_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MONTSERRAT = join(MEDIA_ROOT, '..', 'src', 'brand', 'fonts', 'montserrat-latin.woff2');

const SIZES = {
  '16x9': { width: 1600, height: 900, margin: 64, maxFontSize: 30 },
  '4x5': { width: 1080, height: 1350, margin: 56, maxFontSize: 30 }
} as const;
type SizeName = keyof typeof SIZES;
const MIN_FONT_SIZE = 14;

const usage = () => {
  console.error(
    'Usage: code-card.ts <snippet> [--lang ts] [--title stacktape.ts] [--highlight 3-5,8] [--size 16x9|4x5|all] [--name <output name>]'
  );
  process.exit(1);
};

/** "3-5,8" → {3, 4, 5, 8} (1-based line numbers). */
const parseLineRanges = (value: string | undefined) => {
  const lines = new Set<number>();
  for (const part of (value ?? '').split(',').filter(Boolean)) {
    const [start, end = start] = part.split('-').map((number) => Number.parseInt(number, 10));
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      throw new Error(`Invalid --highlight range: ${part}`);
    }
    for (let line = start; line <= end; line++) lines.add(line);
  }
  return lines;
};

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Shiki joins its line spans with newlines; with block-level lines they would render as extra blank lines.
const renderPage = ({ codeHtml, title, size }: { codeHtml: string; title?: string; size: SizeName }) => {
  const { width, height, margin } = SIZES[size];
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  @font-face { font-family: Montserrat; src: url('${pathToFileURL(MONTSERRAT).href}') format('woff2'); font-weight: 100 900; }
  * { box-sizing: border-box; margin: 0; }
  html, body { width: ${width}px; height: ${height}px; background: ${colors.page}; overflow: hidden; }
  body { display: flex; align-items: center; justify-content: center; padding: ${margin}px; }
  .window { width: 100%; max-height: 100%; display: flex; flex-direction: column; background: ${colors.window}; border: 1px solid ${colors.border}; }
  .title { flex: none; padding: 18px ${terminal.padding}px; border-bottom: 1px solid ${colors.border}; color: ${colors.muted};
    font: 600 20px/1 Montserrat, sans-serif; letter-spacing: 0.01em; }
  .code { min-height: 0; padding: ${terminal.padding}px 0; overflow: hidden; }
  pre.shiki { background: transparent !important; font-size: var(--font-size); line-height: 1.55; }
  pre.shiki, pre.shiki code { font-family: '${terminal.fontFamily}', monospace; font-variant-ligatures: none; }
  pre.shiki code { display: block; }
  .line { display: block; padding: 0 ${terminal.padding}px; border-left: 4px solid transparent; min-height: 1.55em; }
  .line.highlighted { background: ${colors.highlight}; border-left-color: ${colors.teal}; }
</style>
</head>
<body>
  <div class="window">
    ${title ? `<div class="title">${escapeHtml(title)}</div>` : ''}
    <div class="code">${codeHtml.replace(/\n/g, '')}</div>
  </div>
</body>
</html>`;
};

const main = async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      lang: { type: 'string' },
      title: { type: 'string' },
      highlight: { type: 'string' },
      size: { type: 'string', default: 'all' },
      name: { type: 'string' }
    }
  });
  const [snippetPath] = positionals;
  if (!snippetPath || positionals.length > 1) usage();
  const sizes: SizeName[] = values.size === 'all' ? ['16x9', '4x5'] : [values.size as SizeName];
  if (!sizes.every((size) => size in SIZES)) usage();

  const fileName = basename(snippetPath).replace(/\.txt$/, '');
  const lang = values.lang ?? fileName.split('.').pop();
  if (!lang || lang === fileName) throw new Error('Pass --lang; the snippet name has no extension to infer it from.');
  const name = values.name ?? fileName.replace(/\./g, '-');
  const highlighted = parseLineRanges(values.highlight);
  const code = readFileSync(resolve(snippetPath), 'utf8').replace(/\s+$/, '');

  assertTools({ forRecording: false });
  const codeHtml = await codeToHtml(code, {
    lang,
    theme: BLOG_CODE_THEME,
    transformers: [
      {
        line(node, line) {
          if (highlighted.has(line)) this.addClassToHast(node, 'highlighted');
        }
      }
    ]
  });

  const outDir = join(MEDIA_ROOT, 'out', 'code-cards');
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  const renderCard = async (size: SizeName) => {
    const { width, height, maxFontSize } = SIZES[size];
    const htmlPath = join(outDir, `.${name}-${size}.html`);
    writeFileSync(htmlPath, renderPage({ codeHtml, title: values.title, size }));
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(htmlPath).href);
    await page.evaluate(() => document.fonts.ready);
    // The largest font size at which every line fits without clipping, so short snippets read large.
    const fontSize = await page.evaluate(
      ({ max, min }) => {
        const pre = document.querySelector('pre.shiki') as HTMLElement;
        const box = document.querySelector('.code') as HTMLElement;
        for (let candidate = max; candidate >= min; candidate--) {
          pre.style.setProperty('--font-size', `${candidate}px`);
          if (pre.scrollWidth <= box.clientWidth && box.scrollHeight <= box.clientHeight) return candidate;
        }
        return 0;
      },
      { max: maxFontSize, min: MIN_FONT_SIZE }
    );
    if (fontSize === 0) {
      throw new Error(
        `The snippet does not fit a ${size} card at ${MIN_FONT_SIZE}px. Shorten its lines or line count.`
      );
    }
    const outPath = join(outDir, `${name}-${size}.png`);
    await page.screenshot({ path: outPath });
    await page.close();
    console.log(`${outPath}  (${width}×${height}, code at ${fontSize}px)`);
  };
  try {
    await Promise.all(sizes.map(renderCard));
  } finally {
    await browser.close();
  }
};

await main();
