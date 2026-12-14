import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createTwoslasher } from 'twoslash';
import { renderCodeTabs } from '../src/build/code-block.ts';
import { CLI_STACKTAPE_DECLARATIONS_DIR } from '../src/build/cli-generated-inputs.ts';
import { loadTwoslashFsMap, twoslashFiles, TWOSLASH_COMPILER_OPTIONS } from '../src/build/twoslash-types.ts';

test('the virtual filesystem places the stacktape package where TypeScript resolves it', async () => {
  const fsMap = await loadTwoslashFsMap();

  // `createTwoslasher({ fsMap })` roots the virtual filesystem at `/`, so node resolution from
  // `/index.ts` walks `/node_modules/...`. A `file:///` prefix is never on that lookup path.
  assert.ok(fsMap.has('/node_modules/stacktape/package.json'), 'package manifest must be under /node_modules');
  assert.ok(fsMap.has('/node_modules/stacktape/index.d.ts'), 'entry declarations must be under /node_modules');
  assert.equal(
    [...fsMap.keys()].filter((key) => key.startsWith('file:')).length,
    0,
    'no virtual file may use a file:// URL key'
  );
  assert.ok(fsMap.has('/lib.es5.d.ts'), 'the standard library must be at the virtual filesystem root');
  for (const { route, sourcePath, virtualPath } of twoslashFiles()) {
    assert.equal(fsMap.get(virtualPath), readFileSync(sourcePath, 'utf8'), route);
    if (route.startsWith('/stacktape/')) assert.ok(sourcePath.startsWith(CLI_STACKTAPE_DECLARATIONS_DIR));
  }
});

test('a documentation sample really type-checks against the local stacktape declarations', async () => {
  const fsMap = await loadTwoslashFsMap();
  const twoslasher = createTwoslasher({ compilerOptions: TWOSLASH_COMPILER_OPTIONS, fsMap });

  const sample = ["import { defineConfig } from 'stacktape';", '', 'const config = defineConfig;'].join('\n');

  // Error validation ON: an unresolved `stacktape` import throws here with TS2307. This is the
  // assertion the production `noErrorValidation: true` path cannot make for itself.
  const result = twoslasher(sample, 'ts', { handbookOptions: { noErrorValidation: false } });

  assert.deepEqual(
    result.nodes.filter((node) => node.type === 'error'),
    [],
    'the sample must compile cleanly against the local declarations'
  );

  const hover = result.hovers.find((node) => node.target === 'defineConfig');
  assert.ok(hover, 'Twoslash must report a hover for the imported `defineConfig`');
  assert.match(hover.text, /defineConfig/, 'the hover must carry a real signature, not an unresolved `any`');
});

test('the first HTML includes highlighted TypeScript and YAML with documentation on the focused property', async () => {
  const tabs = await renderCodeTabs({
    lang: 'yml',
    stacktapeConfig: true,
    codeBase64: Buffer.from(
      [
        'resources:',
        '  example:',
        '    type: function',
        '    properties:',
        '      # stp-focus',
        '      memory: 512 # [!code highlight]',
        '      # stp-end-focus'
      ].join('\n')
    ).toString('base64')
  });
  assert.deepEqual(
    tabs.map((tab) => tab.label),
    ['TypeScript', 'YAML']
  );
  for (const { html, code, popups } of tabs) {
    assert.match(html, /<pre class="shiki /);
    const hover = html.match(/data-hover="(\d+)"[^>]*>memory<\/span>/);
    assert.ok(hover, 'memory must be a hover target in each language');
    assert.match(popups[Number(hover[1])], /Memory in MB/);
    assert.doesNotMatch(code, /\[!code|stp-(?:end-)?focus/);
  }
  assert.match(tabs[0].code, /new LambdaFunction/);
  assert.match(tabs[1].html, /stacktape-highlighted-line/);
  assert.doesNotMatch(tabs[1].html, /resources/);
  assert.match(tabs[1].code, /resources:/);
});

test('collapsed TypeScript keeps its imports for type resolution and its full source for copying', async () => {
  const [tab] = await renderCodeTabs({
    intellisense: true,
    tabs: [
      {
        label: 'stacktape.ts',
        lang: 'ts',
        code: [
          "import { LambdaFunction } from 'stacktape';",
          'new LambdaFunction({',
          '  memory: 512, // [!code focus] // [!code highlight]',
          '  environment: {},',
          '  // [!code focus-start]',
          '  timeout: 15',
          '  // [!code focus-end]',
          '});'
        ].join('\n')
      }
    ]
  });
  assert.equal(tab.label, 'stacktape.ts');
  assert.match(tab.html, /stacktape-highlighted-line/);
  assert.match(tab.html, /stacktape-focus-placeholder-line/);
  assert.equal(tab.html.replace(/<[^>]*>/g, ''), 'memory: 512,...timeout: 15');
  assert.doesNotMatch(tab.html, /environment|import/);
  assert.match(tab.code, /import .*LambdaFunction[\s\S]+environment/);
  assert.doesNotMatch(tab.code, /\[!code|\.\.\./);
  assert.equal(tab.popups.length, 2);
  assert.match(tab.popups[0], /Memory in MB/);
  assert.match(tab.popups[1], /Max execution time/);
});
