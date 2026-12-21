import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AstroBlock, extractAstroBlocks } from './lint-astro.ts';

const astro = [
  '---',
  "import Card from './Card.astro';",
  'const title = await Astro.props.title;',
  '---',
  '<Card title={title} />',
  '<script>',
  '  const menu = document.querySelector("nav");',
  '</script>',
  '<script is:inline>window.ready = true;</script>',
  '<script src="/analytics.js"></script>',
  '<script type="application/ld+json" set:html={JSON.stringify(node)} />',
  '<script type="module">',
  '  export {};',
  '</script>'
].join('\n');

// The line (1-based) and column (0-based) where `text` starts in a block, which must be where it is in the file.
const positionOf = (block: AstroBlock | undefined, text: string) => {
  assert.ok(block);
  const before = block.code.slice(0, block.code.indexOf(text)).split('\n');
  return { line: before.length, column: before.at(-1)!.length };
};

test('extracts the frontmatter and every inline script, in order', () => {
  assert.deepEqual(
    extractAstroBlocks(astro).map((block) => [block.kind, block.code.trim()]),
    [
      ['frontmatter', "import Card from './Card.astro';\nconst title = await Astro.props.title;"],
      ['script', 'const menu = document.querySelector("nav");'],
      ['script', 'window.ready = true;'],
      ['script', 'export {};']
    ]
  );
});

test('keeps each block at its line and column in the .astro file', () => {
  const [frontmatter, script, inline, module] = extractAstroBlocks(astro);
  assert.deepEqual(positionOf(frontmatter, 'const title'), { line: 3, column: 0 });
  assert.deepEqual(positionOf(script, 'const menu'), { line: 7, column: 2 });
  assert.deepEqual(positionOf(inline, 'window.ready'), { line: 9, column: 18 });
  assert.deepEqual(positionOf(module, 'export'), { line: 13, column: 2 });
});

test('a file without frontmatter yields only its scripts', () => {
  const blocks = extractAstroBlocks('<p>---</p>\n---\n<script>run();</script>\n');
  assert.deepEqual(
    blocks.map((block) => [block.kind, block.code.trim()]),
    [['script', 'run();']]
  );
  assert.deepEqual(positionOf(blocks[0], 'run'), { line: 3, column: 8 });
});

test('skips scripts with a src, a non-JavaScript type or no body', () => {
  assert.deepEqual(
    extractAstroBlocks(
      '<script src="/a.js"></script><script type="application/json">{"a": 1}</script><script>  </script>'
    ),
    []
  );
});
