import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { exportedValueNames, sharedComponentNames } from '../lint/no-duplicate-ui-component.js';
import { countSuppressions, recordGrowth, unexplainedGrowth } from './check-lint-record.ts';
import {
  type AstroBlock,
  compareWithRecord,
  extractAstroBlocks,
  parseLintReport,
  settleRecord,
  updateRecord
} from './lint-astro.ts';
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

test('a rebaselined total explains growth only from its own starting total and up to its limit', () => {
  const rebaselined = { eqeqeq: { from: 3, to: 7 } };
  assert.deepEqual(unexplainedGrowth([{ rule: 'eqeqeq', base: 3, current: 7 }], rebaselined), []);
  // More than the limit.
  assert.equal(unexplainedGrowth([{ rule: 'eqeqeq', base: 3, current: 8 }], rebaselined).length, 1);
  // The change is merged: the base is no longer the starting total.
  assert.equal(unexplainedGrowth([{ rule: 'eqeqeq', base: 7, current: 8 }], rebaselined).length, 1);
  assert.equal(unexplainedGrowth([{ rule: 'no-empty', base: 3, current: 7 }], rebaselined).length, 1);
});

// Built from pieces, so that the comments in this file are not counted by the check it tests.
const eslint = 'eslint';
const disable = `${eslint}-disable`;

test('counts every comment form that switches a check off, including rules configured in a comment', () => {
  const switchedOff = [
    `// ${disable}-next-line no-empty -- reason`,
    `/* ${disable} no-console */`,
    `// @ts-${'ignore'}`,
    `// @ts-${'expect-error'} -- reason`,
    `/* ${eslint} @typescript-eslint/no-explicit-any: 'off' */`,
    `/*${eslint} no-debugger:0*/`,
    `/*\n  ${eslint} no-empty: "warn",\n  no-debugger: off\n*/`
  ];
  assert.equal(countSuppressions(switchedOff.join('\n')), switchedOff.length);
  // Bun reads none of these as rule configuration.
  const ignored = [
    `// ${eslint} no-debugger: off`,
    `/** ${eslint} no-debugger: off */`,
    `/* ${eslint.toUpperCase()} no-debugger: off */`,
    `/* ${eslint}-env node */`,
    `const url = 'https://${eslint}.org/docs';`
  ];
  assert.equal(countSuppressions(ignored.join('\n')), 0);
});

const report = (messages: object[]) => JSON.stringify([{ filePath: 'a.ts', messages }]);
const debuggerMessage = { ruleId: 'no-debugger', message: 'Unexpected', line: 2, column: 3 };

test('a bun lint run counts only with a report that matches its exit code', () => {
  assert.deepEqual(parseLintReport(0, report([]), '', 'a.astro'), []);
  // A file that bun lint ignores gets an empty report.
  assert.deepEqual(parseLintReport(0, '[]', '', 'a.astro'), []);
  assert.deepEqual(parseLintReport(1, report([debuggerMessage]), '', 'a.astro'), [
    { rule: 'no-debugger', message: 'Unexpected', line: 2, column: 3 }
  ]);
  // A run that printed only to stderr, crashed, was cut off or contradicts its exit code fails.
  assert.throws(() => parseLintReport(1, '', 'error: something broke', 'a.astro'), /something broke/);
  assert.throws(() => parseLintReport(0, '', '', 'a.astro'), /not valid JSON/);
  assert.throws(() => parseLintReport(1, report([debuggerMessage]).slice(0, 40), '', 'a.astro'), /not valid JSON/);
  assert.throws(() => parseLintReport(2, report([]), '', 'a.astro'), /did not finish/);
  assert.throws(() => parseLintReport(null, report([]), '', 'a.astro'), /did not finish/);
  assert.throws(() => parseLintReport(1, report([]), '', 'a.astro'), /does not match/);
  assert.throws(() => parseLintReport(0, report([debuggerMessage]), '', 'a.astro'), /does not match/);
  assert.throws(() => parseLintReport(0, '{"messages": []}', '', 'a.astro'), /unknown shape/);
});

test('pruning still fails on a problem the record does not have', () => {
  const newProblem = new Map([
    [
      'src/Page.astro',
      new Map([
        ['no-empty', 1],
        ['no-debugger', 1]
      ])
    ]
  ]);
  const pruned = settleRecord(record, newProblem, ['src/Page.astro'], 'prune', () => true);
  assert.deepEqual(pruned.record['src/Page.astro'], { 'no-empty': { count: 1 } });
  assert.deepEqual(pruned.overRecord, [{ file: 'src/Page.astro', rule: 'no-debugger', found: 1, recorded: 0 }]);
  // Recording everything is the one mode that accepts it.
  const recorded = settleRecord(record, newProblem, ['src/Page.astro'], 'suppress-all', () => true);
  assert.deepEqual(recorded.overRecord, []);
});

test('the shared component names are every component a ui-react module exports', (context) => {
  assert.deepEqual(
    exportedValueNames(
      [
        'export const Button = () => null;',
        'export function ButtonLink() {}',
        'const Inner = () => null;',
        'export { Inner as ButtonContent, type ButtonProps };',
        'export type ButtonVariant = string;',
        'export const COPY_MS = 1;'
      ].join('\n')
    ),
    ['Button', 'ButtonLink', 'COPY_MS', 'ButtonContent']
  );
  const root = mkdtempSync(path.join(tmpdir(), 'ui-react-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'src', 'tabs'), { recursive: true });
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      exports: {
        './tabs': { types: './dist/tabs/Tabs.d.ts', default: './dist/tabs/Tabs.js' },
        './tabs.css': './src/tabs/tabs.css'
      }
    })
  );
  writeFileSync(
    path.join(root, 'src', 'tabs', 'Tabs.tsx'),
    'export const SlidingIndicator = () => null;\nexport const Tabs = () => null;\nexport const TAB_GAP = 4;\n'
  );
  assert.deepEqual(
    [...sharedComponentNames(root)],
    [
      ['SlidingIndicator', '@stacktape/ui-react/tabs'],
      ['Tabs', '@stacktape/ui-react/tabs']
    ]
  );
  // The real package exports more than its module file names say.
  const real = sharedComponentNames();
  for (const name of ['Button', 'ButtonLink', 'ButtonContent', 'Step', 'SlidingIndicator', 'CountBadge'])
    assert.ok(real.has(name), name);
  assert.ok(!real.has('COPY_FEEDBACK_MS'));
});
