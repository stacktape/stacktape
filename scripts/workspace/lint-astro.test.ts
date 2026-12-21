import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordGrowth } from './check-lint-record.ts';
import { type AstroBlock, compareWithRecord, extractAstroBlocks, updateRecord } from './lint-astro.ts';
import { formatRecord, parseRecord } from './lint-record.ts';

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

const record = parseRecord(
  JSON.stringify({
    'src/a.ts': { 'no-empty': { count: 2 } },
    'src/Page.astro': { 'no-empty': { count: 2 }, eqeqeq: { count: 1 } },
    'src/Gone.astro': { 'no-empty': { count: 1 } }
  })
);
const found = new Map([['src/Page.astro', new Map([['no-empty', 1]])]]);

test('an .astro file passes up to its recorded count of each rule', () => {
  const pass = compareWithRecord(
    record,
    new Map([
      [
        'src/Page.astro',
        new Map([
          ['no-empty', 2],
          ['eqeqeq', 1]
        ])
      ]
    ]),
    ['src/Page.astro']
  );
  assert.deepEqual(pass, { overRecord: [], unpruned: [] });
  const over = compareWithRecord(
    record,
    new Map([
      [
        'src/Page.astro',
        new Map([
          ['no-empty', 3],
          ['no-var', 1]
        ])
      ]
    ]),
    ['src/Page.astro']
  );
  assert.deepEqual(over.overRecord, [
    { file: 'src/Page.astro', rule: 'no-empty', found: 3, recorded: 2 },
    { file: 'src/Page.astro', rule: 'no-var', found: 1, recorded: 0 }
  ]);
  assert.deepEqual(over.unpruned, ['src/Page.astro eqeqeq']);
});

test('pruning lowers .astro counts, drops deleted files and keeps the entries bun lint owns', () => {
  const pruned = updateRecord(record, found, 'prune', (file) => file !== 'src/Gone.astro');
  assert.deepEqual(pruned, {
    'src/a.ts': { 'no-empty': { count: 2 } },
    'src/Page.astro': { 'no-empty': { count: 1 } }
  });
  // Pruning never raises a count.
  const raised = updateRecord(record, new Map([['src/Page.astro', new Map([['no-empty', 5]])]]), 'prune', () => true);
  assert.equal(raised['src/Page.astro']?.['no-empty']?.count, 2);
});

test("the record is written in bun lint's format, and growth is counted per rule", () => {
  assert.equal(
    formatRecord({ b: { y: { count: 1 }, x: { count: 2 } }, a: { z: { count: 3 } } }),
    '{\n  "a": {\n    "z": {\n      "count": 3\n    }\n  },\n  "b": {\n    "x": {\n      "count": 2\n    },\n    "y": {\n      "count": 1\n    }\n  }\n}'
  );
  // A problem that moves to another file is not growth; one more problem of a rule is.
  const moved = { 'src/b.ts': { 'no-empty': { count: 2 } } };
  assert.deepEqual(recordGrowth(moved, { 'src/a.ts': { 'no-empty': { count: 2 } } }), []);
  assert.deepEqual(recordGrowth({ ...moved, 'src/c.ts': { eqeqeq: { count: 1 } } }, moved), [
    { rule: 'eqeqeq', base: 0, current: 1 }
  ]);
  assert.throws(() => parseRecord('{"src/a.ts": {"no-empty": {"count": 0}}}'));
});
