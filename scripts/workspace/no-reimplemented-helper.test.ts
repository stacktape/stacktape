// Runs `bun lint` with the stacktape/no-reimplemented-helper rule on small projects in a temporary folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  declaredNames,
  forbiddingRule,
  importTarget,
  isCheckedPath,
  portablePath
} from '../lint/no-reimplemented-helper.js';

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const plugin = path.join(workspaceRoot, 'scripts', 'lint', 'plugin.js');

/** A Git repository with the given files, linted with only this rule. */
const project = (context: TestContext, files: Record<string, string>) => {
  const root = mkdtempSync(path.join(tmpdir(), 'reimplemented-helper-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const all: Record<string, string> = {
    'bunfig.toml': [
      '[lint]',
      `plugins = [${JSON.stringify(plugin)}]`,
      '[lint.categories]',
      'correctness = "off"',
      '[lint.rules]',
      '"stacktape/no-reimplemented-helper" = "error"'
    ].join('\n'),
    '.gitignore': 'node_modules\n',
    ...files
  };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  // The rule keeps its cache in the nearest node_modules.
  mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
  return root;
};

type Finding = { file: string; line: number; message: string };

const lint = (root: string): Finding[] => {
  const result = spawnSync('bun', ['lint', '--no-script', '-f', 'json', '.'], { cwd: root, encoding: 'utf8' });
  const report = JSON.parse(result.stdout) as {
    filePath: string;
    messages: { ruleId: string; line: number; message: string }[];
  }[];
  return report
    .flatMap(({ filePath, messages }) =>
      messages
        .filter(({ ruleId }) => ruleId === 'stacktape/no-reimplemented-helper')
        .map(({ line, message }) => ({ file: portablePath(path.relative(root, filePath)), line, message }))
    )
    .toSorted((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
};

const isRecord = "(value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null";
const pkg = (name: string, extra: object = {}) => JSON.stringify({ name, ...extra });

test('reports a copy in both files, also when parameters, types and the function form differ', (context) => {
  const root = project(context, {
    'package.json': pkg('app'),
    'src/a.ts': `export const isRecord = ${isRecord};\n`,
    'src/b.ts': [
      'function isRecord(input) {',
      '  // The same check.',
      "  return typeof input === 'object' && input !== null;",
      '}',
      'export const use = (x: unknown) => isRecord(x);'
    ].join('\n')
  });
  const findings = lint(root);
  assert.deepEqual(
    findings.map(({ file, line }) => [file, line]),
    [
      ['src/a.ts', 1],
      ['src/b.ts', 1]
    ]
  );
  assert.match(findings[0]!.message, /^isRecord repeats isRecord in .*src\/b\.ts:1\. Export it there and import it/);
  assert.match(findings[1]!.message, /^isRecord repeats isRecord in .*src\/a\.ts:1\. Import it from there/);
});

test('stays silent on different bodies, different names, and bodies whose names mean different things', (context) => {
  const root = project(context, {
    'package.json': pkg('app'),
    // Same name, different job.
    'src/a.ts': 'export const round = (value: number) => Math.round(value * 10) / 10;\n',
    'src/b.ts': 'export const round = (value: number) => Math.round(value);\n',
    // Same body, different name.
    'src/c.ts': 'export const roundTenths = (value: number) => Math.round(value * 10) / 10;\n',
    // Same text, but `PREFIX` and `format` are different things in each file.
    'src/d.ts': "const PREFIX = 'a';\nexport const key = (id: string) => `${PREFIX}:${id}`;\n",
    'src/e.ts': "const PREFIX = 'b';\nexport const key = (id: string) => `${PREFIX}:${id}`;\n",
    'src/f.ts': "import { format } from './one';\nexport const show = (value: number) => format(value);\n",
    'src/g.ts': "import { format } from './two';\nexport const show = (value: number) => format(value);\n",
    // A function that uses its own `this` is not the arrow function with the same body.
    'src/h.ts': 'export function self() {\n  return this;\n}\n',
    'src/i.ts': 'export const self = () => this;\n'
  });
  assert.deepEqual(lint(root), []);
});

test('the same import and the same constant count as the same thing', (context) => {
  const root = project(context, {
    'package.json': pkg('app'),
    'src/one.ts': 'export const format = (value: number) => String(value);\n',
    'src/a.ts': "import { format } from './one';\nexport const show = (value: number) => format(value);\n",
    'src/nested/b.ts': "import { format } from '../one.ts';\nexport const show = (n: number) => format(n);\n"
  });
  assert.deepEqual(
    lint(root).map(({ file }) => file),
    ['src/a.ts', 'src/nested/b.ts']
  );
});

test('functions that use their own module state are not copies', (context) => {
  const listeners = 'const listeners = new Set<() => void>();\n';
  const subscribe =
    'export const subscribe = (listener: () => void) => {\n  listeners.add(listener);\n  return () => listeners.delete(listener);\n};\n';
  const stop = 'let active: { kill: () => void } | undefined;\nexport function stop() {\n  active?.kill();\n}\n';
  const root = project(context, {
    'package.json': pkg('app'),
    'src/a.ts': listeners + subscribe + stop,
    'src/b.ts': listeners + subscribe + stop,
    // The same fixed constant in both modules is the same thing.
    'src/c.ts': "const prefix = 'stp';\nexport const label = (name: string) => `${prefix}-${name}`;\n",
    'src/d.ts': "const prefix = 'stp';\nexport const label = (value: string) => `${prefix}-${value}`;\n"
  });
  assert.deepEqual(
    lint(root).map(({ file }) => file),
    ['src/c.ts', 'src/d.ts']
  );
});

test('tests, fixtures and other packages may keep their own copies', (context) => {
  const root = project(context, {
    'package.json': pkg('app'),
    'src/a.ts': `export const isRecord = ${isRecord};\n`,
    'src/a.test.ts': `const isRecord = ${isRecord};\nexport {};\n`,
    'tests/helpers.ts': `export const isRecord = ${isRecord};\n`,
    'scripts/fixtures/project/index.ts': `export const isRecord = ${isRecord};\n`,
    // A package that does not depend on `app`.
    'other/package.json': pkg('other'),
    'other/src/index.ts': `export const isRecord = ${isRecord};\n`
  });
  assert.deepEqual(lint(root), []);
});

test('points at the export of a workspace package the package depends on', (context) => {
  const root = project(context, {
    'app/package.json': pkg('app', { dependencies: { '@t/text': 'workspace:*' } }),
    'app/src/a.ts':
      "export const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&');\n",
    'text/package.json': pkg('@t/text', { exports: { './regexp': './src/regexp.ts' } }),
    'text/src/regexp.ts':
      "export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&');\n"
  });
  mkdirSync(path.join(root, 'app', 'node_modules', '@t'), { recursive: true });
  symlinkSync(path.join(root, 'text'), path.join(root, 'app', 'node_modules', '@t', 'text'));
  const findings = lint(root);
  assert.deepEqual(
    findings.map(({ file }) => file),
    ['app/src/a.ts']
  );
  assert.match(findings[0]!.message, /Import it from @t\/text\/regexp instead of keeping a copy\./);
});

test('does not tell code to import a script or a module that runs when imported', (context) => {
  const sleep = 'export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));\n';
  const root = project(context, {
    'package.json': pkg('app'),
    'src/a.ts': sleep,
    'scripts/check.ts': sleep,
    'tools/run.ts': `${sleep}await sleep(1);\n`,
    'tools/other.ts': sleep
  });
  const messages = Object.fromEntries(lint(root).map(({ file, message }) => [file, message]));
  // Each points at the original it can import.
  assert.match(messages['scripts/check.ts']!, /in .*src\/a\.ts:1\. Import it from there/);
  assert.match(messages['tools/other.ts']!, /in .*src\/a\.ts:1\. Import it from there/);
  // With only a script or an entry point to point at, the message says so.
  const onlyScript = project(context, { 'package.json': pkg('app'), 'src/a.ts': sleep, 'scripts/check.ts': sleep });
  assert.match(
    lint(onlyScript).find(({ file }) => file === 'src/a.ts')!.message,
    /scripts\/check\.ts:1\. Code outside scripts does not import scripts: export this one and import it in that script/
  );
  const onlyEntry = project(context, {
    'package.json': pkg('app'),
    'a.ts': sleep,
    'run.ts': `${sleep}await sleep(1);\n`
  });
  assert.match(
    lint(onlyEntry).find(({ file }) => file === 'a.ts')!.message,
    /run\.ts:1\. That file runs code when it is imported\. Move the function to a module under/
  );
});

test('a cached run reports the same, and a changed file is read again', (context) => {
  const root = project(context, {
    'package.json': pkg('app'),
    'src/a.ts': `export const isRecord = ${isRecord};\n`,
    'src/b.ts': `export const isRecord = ${isRecord};\n`
  });
  const first = lint(root);
  assert.equal(first.length, 2);
  assert.equal(readdirSync(path.join(root, 'node_modules', '.cache', 'stacktape-lint')).length, 1);
  assert.deepEqual(lint(root), first);
  writeFileSync(path.join(root, 'src', 'b.ts'), 'export const isRecord = (value: unknown) => value !== null;\n');
  assert.deepEqual(lint(root), []);
  // A new copy that Git does not track yet counts too.
  writeFileSync(path.join(root, 'src', 'c.ts'), `export const isRecord = ${isRecord};\n`);
  assert.deepEqual(
    lint(root).map(({ file }) => file),
    ['src/a.ts', 'src/c.ts']
  );
});

test('reads Windows paths the same way as Linux paths', () => {
  // `bun lint` on Windows hands the rule paths with backslashes; these run on every system.
  assert.equal(isCheckedPath('apps\\cli\\src\\utils\\a.ts'), true);
  assert.equal(isCheckedPath('apps\\cli\\tests\\a.ts'), false);
  assert.equal(isCheckedPath('apps\\cli\\src\\a.test.ts'), false);
  assert.equal(isCheckedPath('apps\\cli\\starter-projects\\x\\a.ts'), false);
  assert.equal(importTarget('C:\\repo\\src\\a.ts', './one'), 'C:/repo/src/one');
  assert.equal(importTarget('C:\\repo\\src\\nested\\b.ts', '../one/index.ts'), 'C:/repo/src/one');
  assert.equal(importTarget('/repo/src/nested/b.ts', '../one/index.ts'), '/repo/src/one');
  assert.equal(importTarget('C:\\repo\\src\\a.ts', '@t/text'), '@t/text');
});

test('finds the functions a module declares at the top level, also with a type annotation', () => {
  const source = [
    'export const a = (x: number) => x;',
    'const notAFunction = 3;',
    'export async function b() {}',
    'const c: (value: unknown, message: string) => asserts value = (value, message) => {};',
    'export const d =',
    '  async () => {};',
    'const e = useValue();',
    '  const nested = () => 1;'
  ].join('\n');
  assert.deepEqual([...declaredNames(source)], ['a', 'b', 'c', 'd']);
});

test('knows which imports the architecture rules forbid', () => {
  const at = (file: string) => path.join(workspaceRoot, file);
  assert.equal(forbiddingRule(at('packages/naming/src/a.ts'), at('apps/cli/src/b.ts')), 'packages-do-not-import-apps');
  assert.equal(
    forbiddingRule(at('apps/cli/src/a.ts'), at('apps/console/api/src/b.ts')),
    'public-does-not-import-private-console'
  );
  assert.equal(forbiddingRule(at('apps/cli/src/a.ts'), at('apps/cli/src/utils/b.ts')), undefined);
});
