// Runs `bun lint` with the stacktape/no-reimplemented-helper rule on small projects in a temporary folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  adviceFor,
  declaredNames,
  forbiddingRule,
  importTarget,
  isCheckedPath,
  portablePath,
  preferred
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

const lint = (root: string, targets = ['.']): Finding[] => {
  const result = spawnSync('bun', ['lint', '--no-script', '-f', 'json', ...targets], { cwd: root, encoding: 'utf8' });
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
const git = (root: string, ...args: string[]) => assert.equal(spawnSync('git', args, { cwd: root }).status, 0);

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

test('code that runs differently is not a copy, even when only a mark differs', (context) => {
  const root = project(context, {
    'package.json': pkg('app'),
    // `a?.b.c` throws when `a.b` is undefined, `a.b?.c` returns undefined.
    'src/a.ts': 'export const output = (value: { b?: { c: number } }) => value?.b!.c;\n',
    'src/b.ts': 'export const output = (value: { b?: { c: number } }) => value.b?.c;\n',
    // String.raw returns the raw text, and `\\d` and `d` are the same once cooked.
    'src/c.ts': 'export const digits = () => String.raw`\\d+`;\n',
    'src/d.ts': 'export const digits = () => String.raw`d+`;\n',
    // Enum values are code.
    'src/e.ts': 'export const level = () => {\n  enum Level { Low = 1 }\n  return Level.Low;\n};\n',
    'src/f.ts': 'export const level = () => {\n  enum Level { Low = 2 }\n  return Level.Low;\n};\n',
    // A declared field is not created; a field without `declare` is.
    'src/g.ts': 'export const shape = () => Object.keys(new (class { declare size: number })());\n',
    'src/h.ts': 'export const shape = () => Object.keys(new (class { size: number })());\n'
  });
  assert.deepEqual(lint(root), []);
});

test('a module array or object counts as state unless nothing can change it', (context) => {
  const check = 'export const check = (name: string) => {\n  results.push(name);\n};\n';
  const level = 'export const level = (index: 0 | 1) => LEVELS[index];\n';
  const root = project(context, {
    'package.json': pkg('app'),
    'src/a.ts': `const results: string[] = [];\n${check}`,
    'src/b.ts': `const results: string[] = [];\n${check}`,
    'src/c.ts': `const LEVELS = ['low', 'high'] as const;\n${level}`,
    'src/d.ts': `const LEVELS = ['low', 'high'] as const;\n${level}`,
    'src/e.ts': `const LEVELS = Object.freeze(['low', 'high']);\n${level.replace('level', 'frozen')}`,
    'src/f.ts': `const LEVELS = Object.freeze(['low', 'high']);\n${level.replace('level', 'frozen')}`
  });
  assert.deepEqual(
    lint(root).map(({ file }) => file),
    ['src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts']
  );
});

test('a relative import, require or import.meta belongs to its own file', (context) => {
  const root = project(context, {
    'package.json': pkg('app'),
    'src/a/load.ts': "export const load = () => import('./index');\n",
    'src/b/load.ts': "export const load = () => import('./index');\n",
    'src/a/here.ts': 'export const here = () => import.meta.dir;\n',
    'src/b/here.ts': 'export const here = () => import.meta.dir;\n',
    'src/a/config.ts': "export const config = () => require('./config.json');\n",
    'src/b/config.ts': "export const config = () => require('./config.json');\n",
    'src/a/folder.ts': 'export const folder = () => __dirname;\n',
    'src/b/folder.ts': 'export const folder = () => __dirname;\n',
    // The same module from two folders is the same import.
    'src/a/shared.ts': "export const shared = () => import('../shared/index.ts');\n",
    'src/b/shared.ts': "export const shared = () => import('../shared');\n"
  });
  assert.deepEqual(
    lint(root).map(({ file }) => file),
    ['src/a/shared.ts', 'src/b/shared.ts']
  );
});

test('a dependency export that the architecture rules forbid is not offered as an import', () => {
  const at = (file: string) => path.join(workspaceRoot, file);
  const original = preferred(at('packages/naming/src/a.ts'), [
    { file: at('apps/cli/src/utils/b.ts'), line: 3, exported: true, specifier: 'stacktape/utils' }
  ]);
  assert.match(
    adviceFor(at('packages/naming/src/a.ts'), original),
    /^This file may not import from there \(packages-do-not-import-apps\)\. Keep one copy in a module both files may import, under \., and import it in both\.$/
  );
});

test('does not advise an import that would close a cycle', (context) => {
  const pad = "export const pad = (text: string) => text.padStart(8, ' ');\n";
  const root = project(context, {
    'package.json': pkg('app'),
    'src/lines.ts': pad,
    'src/scan.ts': `import { pad as padLine } from './lines';\n${pad}export const both = (text: string) => padLine(pad(text));\n`
  });
  const messages = Object.fromEntries(lint(root).map(({ file, message }) => [file, message]));
  assert.match(
    messages['src/lines.ts']!,
    /scan\.ts:2\. That file imports this one, so importing it back would make a cycle\. Move the function to a module under .*src and import it in both\./
  );
  assert.match(messages['src/scan.ts']!, /lines\.ts:1\. Import it from there instead of keeping a copy\./);
});

test('a module whose top level calls something runs code when imported', (context) => {
  const pascal = 'export const pascal = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);\n';
  const reads = (file: string) =>
    project(context, {
      'package.json': pkg('app'),
      'src/a.ts': pascal,
      [file]: pascal
    });
  const replay = reads('src/replay.ts');
  writeFileSync(
    path.join(replay, 'src', 'replay.ts'),
    `import { readFileSync } from 'node:fs';\nconst catalog = JSON.parse(readFileSync('catalog.json', 'utf8'));\n${pascal}export const size = () => catalog.length;\n`
  );
  assert.match(
    lint(replay).find(({ file }) => file === 'src/a.ts')!.message,
    /replay\.ts:3\. That file runs code when it is imported\./
  );
  // Building a value is not work: `join`, `Math.max`, `new Set()` and code under an entry-point check.
  const paths = reads('src/paths.ts');
  writeFileSync(
    path.join(paths, 'src', 'paths.ts'),
    [
      "import { join } from 'node:path';",
      "const root = join(import.meta.dir, '..');",
      'const widest = Math.max(1, 2);',
      'const seen = new Set<string>();',
      pascal,
      'if (import.meta.main) console.log(root, widest, seen);'
    ].join('\n')
  );
  assert.match(
    lint(paths).find(({ file }) => file === 'src/a.ts')!.message,
    /paths\.ts:5\. Import it from there instead of keeping a copy\./
  );
});

test('the staged text of a file is not remembered as the file on disk', (context) => {
  const copy = `export const isRecord = ${isRecord};\n`;
  const other = 'export const isRecord = (value: unknown) => value !== undefined;\n';
  const root = project(context, { 'package.json': pkg('app'), 'src/a.ts': copy, 'src/b.ts': copy });
  git(root, 'add', '.');
  // The staged b.ts is a copy; the one on disk is not.
  writeFileSync(path.join(root, 'src', 'b.ts'), other);
  assert.deepEqual(
    lint(root, ['--staged']).map(({ file }) => file),
    ['src/b.ts']
  );
  assert.deepEqual(lint(root), []);
  // The other order: the file on disk first, then its staged text.
  assert.deepEqual(
    lint(root, ['--staged']).map(({ file }) => file),
    ['src/b.ts']
  );
});

test('follows a re-export to the function behind it', (context) => {
  const isThing = "export const isThing = (value: unknown) => typeof value === 'object' && value !== null;\n";
  const root = project(context, {
    'app/package.json': pkg('app', { dependencies: { '@t/lib': 'workspace:*' } }),
    'app/src/a.ts': isThing,
    'app/src/b.ts': isThing.replaceAll('isThing', 'isOther'),
    'lib/package.json': pkg('@t/lib', { exports: { './tooling': './src/tooling.ts', './more': './src/more.ts' } }),
    'lib/src/config.ts': `${isThing}${isThing.replaceAll('isThing', 'isOther')}`,
    'lib/src/tooling.ts': "export { isThing } from './config.ts';\n",
    'lib/src/more.ts': "import { isOther } from './config';\nexport { isOther };\n"
  });
  mkdirSync(path.join(root, 'app', 'node_modules', '@t'), { recursive: true });
  symlinkSync(path.join(root, 'lib'), path.join(root, 'app', 'node_modules', '@t', 'lib'));
  const findings = lint(root).filter(({ file }) => file.startsWith('app/'));
  assert.deepEqual(
    findings.map(({ file }) => file),
    ['app/src/a.ts', 'app/src/b.ts']
  );
  assert.match(findings[0]!.message, /Import it from @t\/lib\/tooling instead of keeping a copy\./);
  assert.match(findings[1]!.message, /Import it from @t\/lib\/more instead of keeping a copy\./);
});

test('reports a function that takes the name of one that three other files import', (context) => {
  const formatSize = 'export const formatSize = (bytes: number) => `${bytes} B`;\n';
  const root = project(context, {
    'package.json': pkg('app'),
    // An alias, a comment and a trailing comma, as tsconfig.json allows.
    'tsconfig.json': '{\n  // Aliases.\n  "compilerOptions": { "paths": { "@shared/*": ["./src/shared/*"] }, },\n}\n',
    'src/shared/format.ts': formatSize,
    'src/shared/pad.ts': "export const pad = (text: string) => text.padStart(8, ' ');\n",
    'src/a.ts':
      "import { formatSize } from './shared/format';\nimport { pad } from './shared/pad';\nexport const a = () => pad(formatSize(1));\n",
    'src/b.ts':
      "import { formatSize } from '@shared/format';\nimport { pad } from '@shared/pad';\nexport const b = () => pad(formatSize(2));\n",
    'src/c.ts': "import { formatSize } from './shared/format.ts';\nexport const c = () => formatSize(3);\n",
    // Takes the taken name with another job.
    'src/d.ts':
      'const formatSize = (bytes: number) => `${Math.round(bytes / 1024)} KB`;\nexport const d = () => formatSize(4);\n',
    // Exported, so it is a name of its own module's interface; two importers do not make `pad` taken.
    'src/e.ts': 'export const formatSize = (kilobytes: number) => `${kilobytes} KB`;\n',
    'src/f.ts': "const pad = (text: string) => text.padEnd(8, ' ');\nexport const f = () => pad('x');\n",
    // A copy gets the copy message only.
    'src/g.ts': `${formatSize.replace('export ', '')}export const g = () => formatSize(5);\n`
  });
  const findings = lint(root);
  assert.deepEqual(
    findings.map(({ file, line }) => [file, line]),
    [
      ['src/d.ts', 1],
      ['src/g.ts', 1],
      ['src/shared/format.ts', 1]
    ]
  );
  assert.match(
    findings[0]!.message,
    /^formatSize has the name of formatSize in .*src\/shared\/format\.ts:1, which 3 other files import\. If this one does the same job, import that one instead; if not, give this one another name\.$/
  );
  assert.match(findings[1]!.message, /^formatSize repeats formatSize in .*src\/shared\/format\.ts:1\./);
});

test('does not report product code for a name that only files it may not import share', (context) => {
  const wait = 'export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));\n';
  const root = project(context, {
    'package.json': pkg('app'),
    // Scripts share `wait`; product code may not import a script.
    'scripts/support.ts': wait,
    'scripts/x.ts': "import { wait } from './support';\nawait wait(1);\n",
    'scripts/y.ts': "import { wait } from './support';\nawait wait(2);\n",
    'scripts/z.ts': "import { wait } from './support';\nawait wait(3);\n",
    'src/h.ts': "const wait = (step: string) => ({ type: 'wait', step });\nexport const h = () => wait('check');\n",
    // A module that runs code when imported shares `retry`; nobody can import it without running that code.
    'src/entry.ts': 'export const retry = (times: number) => times + 1;\nconsole.log(retry(1));\n',
    'src/p.ts': "import { retry } from './entry';\nexport const p = () => retry(2);\n",
    'src/q.ts': "import { retry } from './entry';\nexport const q = () => retry(3);\n",
    'src/r.ts': "import { retry } from './entry';\nexport const r = () => retry(4);\n",
    'src/s.ts': "const retry = (step: string) => `${step} again`;\nexport const s = () => retry('check');\n",
    // A script may import the scripts' `wait`, so a script with another `wait` is still told.
    'scripts/w.ts': "const wait = (step: string) => step;\nexport const w = () => wait('check');\n"
  });
  const findings = lint(root);
  assert.deepEqual(
    findings.map(({ file, line }) => [file, line]),
    [['scripts/w.ts', 1]]
  );
  assert.match(
    findings[0]!.message,
    /^wait has the name of wait in .*scripts\/support\.ts:1, which 3 other files import\./
  );
});

test('reads export lists and default exports on both sides', (context) => {
  const formatSize = 'const formatSize = (bytes: number) => `${bytes} B`;\n';
  const root = project(context, {
    'package.json': pkg('app'),
    // Shared through an export list.
    'src/shared/format.ts': `${formatSize}export { formatSize };\n`,
    'src/a.ts': "import { formatSize } from './shared/format';\nexport const a = () => formatSize(1);\n",
    'src/b.ts': "import { formatSize } from './shared/format';\nexport const b = () => formatSize(2);\n",
    'src/c.ts': "import { formatSize } from './shared/format';\nexport const c = () => formatSize(3);\n",
    'src/d.ts':
      'const formatSize = (bytes: number) => `${Math.round(bytes / 1024)} KB`;\nexport const d = () => formatSize(4);\n',
    // Exported under another name or as the default: names of their modules' interfaces, so not reported.
    'src/kb.ts': 'const formatSize = (kilobytes: number) => `${kilobytes} KB`;\nexport { formatSize as formatKb };\n',
    'src/mb.ts': 'const formatSize = (megabytes: number) => `${megabytes} MB`;\nexport default formatSize;\n',
    // Shared as a default export, imported by three files under names of their own.
    'src/shared/pad.ts': "const pad = (text: string) => text.padStart(8, ' ');\nexport default pad;\n",
    'src/p.ts': "import pad from './shared/pad';\nexport const p = () => pad('p');\n",
    'src/q.ts': "import padText from './shared/pad';\nexport const q = () => padText('q');\n",
    'src/r.ts': "import padLeft from './shared/pad';\nexport const r = () => padLeft('r');\n",
    'src/s.ts': "const pad = (text: string) => text.padEnd(8, ' ');\nexport const s = () => pad('s');\n",
    // `trim` is shared; functions of that name exported through a list or as the default are not reported.
    'src/shared/trim.ts': 'export const trim = (text: string) => text.trim();\n',
    'src/x.ts': "import { trim } from './shared/trim';\nexport const x = () => trim(' x ');\n",
    'src/y.ts': "import { trim } from './shared/trim';\nexport const y = () => trim(' y ');\n",
    'src/z.ts': "import { trim } from './shared/trim';\nexport const z = () => trim(' z ');\n",
    'src/trim-all.ts': "const trim = (text: string) => text.replaceAll(' ', '');\nexport { trim as trimAll };\n",
    'src/trim-end.ts': 'const trim = (text: string) => text.trimEnd();\nexport default trim;\n'
  });
  const findings = lint(root);
  assert.deepEqual(
    findings.map(({ file, line }) => [file, line]),
    [
      ['src/d.ts', 1],
      ['src/s.ts', 1]
    ]
  );
  assert.match(
    findings[0]!.message,
    /^formatSize has the name of formatSize in .*src\/shared\/format\.ts:1, which 3 other/
  );
  assert.match(
    findings[1]!.message,
    /^pad has the name of pad in .*src\/shared\/pad\.ts:1, which 3 other files import\./
  );
});

test('does not advise an import that would close a cycle through an alias or another module', (context) => {
  const pad = "export const pad = (text: string) => text.padStart(8, ' ');\n";
  const trim = 'export const trim = (text: string) => text.trim();\n';
  const root = project(context, {
    'package.json': pkg('app'),
    'tsconfig.json': '{ "compilerOptions": { "paths": { "@utils/*": ["./src/utils/*"] } } }\n',
    // scan.ts imports lines.ts through an alias.
    'src/utils/lines.ts': pad,
    'src/scan.ts': `import { pad as padLine } from '@utils/lines';\n${pad}export const both = (text: string) => padLine(pad(text));\n`,
    // view.ts reaches text.ts through a module that re-exports it.
    'src/text.ts': trim,
    'src/barrel.ts': "export { trim as trimText } from './text';\n",
    'src/view.ts': `import { trimText } from './barrel';\n${trim}export const view = (text: string) => trimText(trim(text));\n`
  });
  const messages = Object.fromEntries(lint(root).map(({ file, message }) => [file, message]));
  assert.match(
    messages['src/utils/lines.ts']!,
    /scan\.ts:2\. That file imports this one, so importing it back would make a cycle\./
  );
  assert.match(
    messages['src/text.ts']!,
    /view\.ts:2\. That file imports this one, so importing it back would make a cycle\./
  );
  assert.match(messages['src/scan.ts']!, /lines\.ts:1\. Import it from there instead of keeping a copy\./);
  assert.match(messages['src/view.ts']!, /text\.ts:1\. Import it from there instead of keeping a copy\./);
});

test('does not advise importing a module that is loaded on demand into code loaded with something else', (context) => {
  const formatDate = 'export const formatDate = (date: Date) => date.toISOString();\n';
  const muted = 'export const muted = (text: string) => `(${text})`;\n';
  const root = project(context, {
    'package.json': pkg('app'),
    'src/main.ts': [
      "import { clock } from './clock';",
      "import { stamp } from './stamp';",
      "export const pages = [() => import('./pages/report'), () => import('./pages/a'), () => import('./pages/b')];",
      "export const more = [() => import('./pages/c'), () => import('./pages/settings'), () => import('./pages/security')];",
      'export const now = () => clock() + stamp();'
    ].join('\n'),
    // Three lazy pages import a formatter from a fourth.
    'src/pages/report.ts': formatDate,
    'src/pages/a.ts': "import { formatDate } from './report';\nexport const a = () => formatDate(new Date());\n",
    'src/pages/b.ts': "import { formatDate } from './report';\nexport const b = () => formatDate(new Date());\n",
    'src/pages/c.ts': "import { formatDate } from './report';\nexport const c = () => formatDate(new Date());\n",
    // Loaded with the entry: another formatDate, and a copy of the page's.
    'src/clock.ts':
      'const formatDate = (date: Date) => date.toLocaleString();\nexport const clock = () => formatDate(new Date());\n',
    'src/stamp.ts': `${formatDate.replace('export ', '')}export const stamp = () => formatDate(new Date());\n`,
    // A module that only the settings page loads, which three of its modules import.
    'src/pages/settings.ts': [
      "import { members } from './settings/members';",
      "import { domains } from './settings/domains';",
      "import { tokens } from './settings/tokens';",
      "import { audit } from './settings/audit';",
      'export const settings = () => [members(), domains(), tokens(), audit()];'
    ].join('\n'),
    'src/pages/settings/sso.ts': muted,
    'src/pages/settings/members.ts': "import { muted } from './sso';\nexport const members = () => muted('members');\n",
    'src/pages/settings/domains.ts': "import { muted } from './sso';\nexport const domains = () => muted('domains');\n",
    'src/pages/settings/tokens.ts': "import { muted } from './sso';\nexport const tokens = () => muted('tokens');\n",
    // Loaded by the settings page too: told.
    'src/pages/settings/audit.ts':
      "const muted = (text: string) => text.toLowerCase();\nexport const audit = () => muted('Audit');\n",
    // Another lazy page: not told, because importing would load the settings page's module with it.
    'src/pages/security.ts':
      "const muted = (text: string) => text.toUpperCase();\nexport const security = () => muted('s');\n"
  });
  const findings = lint(root);
  assert.deepEqual(
    findings.map(({ file, line }) => [file, line]),
    [
      ['src/pages/report.ts', 1],
      ['src/pages/settings/audit.ts', 1],
      ['src/stamp.ts', 1]
    ]
  );
  assert.match(
    findings[1]!.message,
    /^muted has the name of muted in .*src\/pages\/settings\/sso\.ts:1, which 3 other/
  );
  assert.match(
    findings[2]!.message,
    /report\.ts:1\. That file is loaded on demand, with import\(\), and importing it here would load it with this file\. Move the function to a module under .*src and import it in both\.$/
  );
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
