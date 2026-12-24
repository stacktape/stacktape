import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  locateConfigFile,
  projectSettingsForCommand,
  projectSettingsFromSource,
  readPlainSettings,
  readCommandProjectSettings,
  readProjectSettingsFile
} from './project-settings';

const directories: string[] = [];
const project = (files: Record<string, string>) => {
  const directory = mkdtempSync(join(tmpdir(), 'stp-project-settings-'));
  directories.push(directory);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(directory, name), content);
  return directory;
};
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const read = (source: string, filePath = '/project/stacktape.ts') => projectSettingsFromSource({ source, filePath });

describe('reading project settings from TypeScript and JavaScript without running them', () => {
  test.each([
    [
      'the documented form',
      "import { defineConfig } from 'stacktape';\nexport default defineConfig({ projectName: 'shop', region: 'eu-west-1' }, ({ stage }) => ({ resources: {} }));",
      { projectName: 'shop', region: 'eu-west-1' }
    ],
    [
      'quoted keys, double quotes and template literals',
      'export default defineConfig({ "projectName": "shop", region: `us-east-1` }, () => ({ resources: {} }));',
      { projectName: 'shop', region: 'us-east-1' }
    ],
    [
      'only a region',
      "export default defineConfig({ region: 'eu-central-1' }, () => ({ resources: {} }));",
      { region: 'eu-central-1' }
    ],
    [
      'a default export through a top-level const, with type wrappers',
      "const config = defineConfig({ projectName: 'shop' as const }, () => ({ resources: {} })) satisfies unknown;\nexport default config;",
      { projectName: 'shop' }
    ],
    [
      'an aliased import',
      "import { defineConfig as stacktapeConfig } from 'stacktape';\nexport default stacktapeConfig({ projectName: 'shop' }, () => ({ resources: {} }));",
      { projectName: 'shop' }
    ],
    [
      'a namespace import',
      "import * as stacktape from 'stacktape';\nexport default stacktape.defineConfig({ projectName: 'shop' }, () => ({ resources: {} }));",
      { projectName: 'shop' }
    ],
    [
      'an `export { config as default }` of a top-level const',
      "export const config = defineConfig({ projectName: 'shop', region: 'eu-west-1' }, () => ({ resources: {} }));\nexport { config as default };",
      { projectName: 'shop', region: 'eu-west-1' }
    ],
    ['the one-argument form', 'export default defineConfig(({ stage }) => ({ resources: {} }));', {}],
    [
      'the one-argument form with a function reference',
      'const build = () => ({ resources: {} });\nexport default defineConfig(build);',
      {}
    ],
    ['a file without defineConfig', 'export default { resources: {} };', {}]
  ])('%s', async (_name, source, expected) => {
    expect(await read(source)).toEqual(expected);
  });

  const documented = (call: string, before = "import { defineConfig, LambdaFunction } from 'stacktape';\n\n") =>
    `${before}export default defineConfig(${call}\n  const name = \`api-\${stage}\`;\n  return { resources: {} };\n});\n`;

  test.each([
    documented("{ projectName: 'shop', region: 'eu-west-1' }, ({ stage, isProd }) => {"),
    documented('{ projectName: "shop", region: "eu-west-1" }, ({ stage }) => {'),
    documented("{ projectName: 'shop', region: 'eu-west-1' }, () => {").replace(
      'resources: {}',
      "url: 'https://{a}', // don't {\n    name: `x-${stage}-{`,\n    list: [{ a: 1 }, {\n  b: 2\n}]"
    ),
    documented("{\n  projectName: 'shop',\n  region: 'eu-west-1',\n}, () => {").replaceAll('\n', '\r\n'),
    "import { defineConfig } from 'stacktape';\nexport default defineConfig(\n  { projectName: 'shop', region: 'eu-west-1' },\n  () => ({\n    resources: {}\n  })\n);\n"
  ])('reads the documented form without the TypeScript parser: %j', async (source) => {
    expect(readPlainSettings(source)).toEqual({ projectName: 'shop', region: 'eu-west-1' });
    expect(await read(source)).toEqual({ projectName: 'shop', region: 'eu-west-1' });
  });

  test.each([
    ['a commented-out call', documented("{ projectName: 'shop' }, () => {", '// export default defineConfig({}, 1)\n')],
    ['a comment that names it', documented("{ projectName: 'shop' }, () => {", '/* defineConfig */ // defineConfig\n')],
    ['a comment in the settings', documented("{ projectName: 'shop' /* prod */ }, () => {")],
    ['an escape', documented(String.raw`{ projectName: 'sh\u006fp' }, () => {`)],
    ['a computed value', documented("{ projectName: 'shop' + suffix }, () => {")],
    ['an unknown setting', documented("{ projectName: 'shop', stage: 'dev' }, () => {")],
    ['a duplicate', documented("{ region: 'eu-west-1', region: 'us-east-1' }, () => {")],
    ['settings only', "export default defineConfig({ projectName: 'shop' });\n"],
    ['a third argument', `${documented("{ projectName: 'shop' }, () => {").trimEnd().slice(0, -2)}, {});\n`],
    [
      'a third argument on several lines',
      "export default defineConfig({ region: 'eu-west-1' }, () => ({\n  resources: {}\n}), {\n});\n"
    ],
    ['another default export', `${documented("{ projectName: 'shop' }, () => {", 'export { x as default };\n')}`],
    [
      'a third argument after a function that ends on its return line',
      "import { defineConfig } from 'stacktape';\nexport default defineConfig({ projectName: 'shop' }, () => {\n  return { resources: {} }; }, {\n  region: 'eu-west-1'\n});\n"
    ],
    [
      'a second call inside the function',
      "const stp = require('stacktape');\nexport default defineConfig({ projectName: 'shop' }, () => {\n  stp.defineConfig({ projectName: 'other' }, () => ({}));\n  return { resources: {} };\n});\n"
    ],
    [
      'a second call before it',
      "const other = stp.defineConfig({ projectName: 'other' }, () => ({}));\nexport default defineConfig({ projectName: 'shop' }, () => {\n  return { resources: {} };\n});\n"
    ],
    [
      'a call inside a comment',
      "import { defineConfig } from 'stacktape';\n/*\nexport default defineConfig({ projectName: 'shop' }, () => {\n*/\nexport const build = wrap(() => {\n  return {};\n});\n"
    ],
    [
      'a call inside a template literal',
      "import { defineConfig } from 'stacktape';\nconst example = `\nexport default defineConfig({ projectName: 'shop' }, () => {\n`;\nexport const build = wrap(() => {\n  return {};\n});\n"
    ],
    [
      'a second call under another name',
      "import { defineConfig as cfg, defineConfig } from 'stacktape';\ncfg({ projectName: 'other' }, () => ({}));\nexport default defineConfig({ projectName: 'shop' }, () => {\n  return { resources: {} };\n});\n"
    ],
    [
      'a second call under a name imported with quotes',
      "import { defineConfig, \"defineConfig\" as alt } from 'stacktape';\nalt({ projectName: 'other' }, () => ({}));\nexport default defineConfig({ projectName: 'shop' }, () => {\n  return { resources: {} };\n});\n"
    ],
    [
      'a second call under a name imported around a comment',
      "import {\n  defineConfig,\n  defineConfig // }\n    as alt\n} from 'stacktape';\nalt({ projectName: 'other' }, () => ({}));\nexport default defineConfig({ projectName: 'shop' }, () => {\n  return { resources: {} };\n});\n"
    ],
    [
      'a second call after an import inside a template literal',
      "const example = `\nimport {\n`;\nstp.defineConfig({ projectName: 'other' }, () => ({}));\nexport default defineConfig({ projectName: 'shop' }, () => {\n  return { resources: {} };\n});\n"
    ],
    [
      'braces it cannot count',
      documented("{ projectName: 'shop' }, () => {").replace('resources: {}', 'pattern: /["{]/')
    ]
  ])('leaves %s to the TypeScript parser', (_name, source) => {
    expect(readPlainSettings(source)).toBeUndefined();
  });

  test('reads a CommonJS stacktape.js config', async () => {
    expect(
      await read(
        "const { defineConfig } = require('stacktape');\nmodule.exports = defineConfig({ projectName: 'shop', region: 'eu-west-1' }, () => ({ resources: {} }));",
        '/project/stacktape.js'
      )
    ).toEqual({ projectName: 'shop', region: 'eu-west-1' });
  });

  test.each([
    [
      'a settings variable',
      "const settings = { projectName: 'shop' };\nexport default defineConfig(settings, () => ({ resources: {} }));",
      'the first argument of `defineConfig` must be an object literal written in the config file.'
    ],
    [
      'a computed value',
      "export default defineConfig({ projectName: process.env.NAME ?? 'shop' }, () => ({ resources: {} }));",
      "`projectName` must be a string literal. Received `process.env.NAME ?? 'shop'`, which is computed when the config runs."
    ],
    [
      'an interpolated template',
      'const team = "a";\nexport default defineConfig({ projectName: `shop-${team}` }, () => ({ resources: {} }));',
      'must be a string literal'
    ],
    [
      'a shorthand property',
      "const projectName = 'shop';\nexport default defineConfig({ projectName }, () => ({ resources: {} }));",
      '`projectName` is not supported in the settings object.'
    ],
    [
      'a spread',
      "const base = { projectName: 'shop' };\nexport default defineConfig({ ...base }, () => ({ resources: {} }));",
      '`...base` is not supported in the settings object.'
    ],
    [
      'an unknown setting',
      "export default defineConfig({ projectName: 'shop', stage: 'dev' }, () => ({ resources: {} }));",
      'the settings object accepts only `projectName` and `region`, not `stage`.'
    ],
    [
      'a duplicate setting',
      "export default defineConfig({ region: 'eu-west-1', region: 'us-east-1' }, () => ({ resources: {} }));",
      '`region` is declared twice.'
    ],
    [
      'an unsupported region',
      "export default defineConfig({ region: 'mars-north-1' }, () => ({ resources: {} }));",
      '`region` must be a supported AWS region such as `eu-west-1`. Received `mars-north-1`.'
    ],
    [
      'an invalid project name',
      "export default defineConfig({ projectName: 'My Shop' }, () => ({ resources: {} }));",
      '`projectName` must contain only lowercase letters, numbers and dashes. Received `My Shop`.'
    ],
    [
      'a settings call wrapped in another call',
      "const wrap = (config) => config;\nexport default wrap(defineConfig({ projectName: 'shop', region: 'eu-west-1' }, () => ({ resources: {} })));",
      'could not find the `defineConfig(settings, fn)` call as the default export'
    ],
    [
      'a settings call that is not exported by default',
      "export const config = defineConfig({ region: 'eu-west-1' }, () => ({ resources: {} }));\nexport default { resources: {} };",
      'could not find the `defineConfig(settings, fn)` call as the default export'
    ],
    [
      'a settings call inside a function',
      "const make = () => defineConfig({ region: 'eu-west-1' }, () => ({ resources: {} }));\nexport default make();",
      'could not find the `defineConfig(settings, fn)` call as the default export'
    ],
    [
      'three arguments',
      "export default defineConfig({ projectName: 'shop' }, () => ({ resources: {} }), {});",
      '`defineConfig` takes the settings object and the config function, nothing else.'
    ]
  ])('rejects %s with the supported form', async (_name, source, problem) => {
    const error = await read(source).then(
      () => undefined,
      (caught: unknown) => caught as { code: string; message: string; hints: string[] }
    );
    expect(error?.code).toBe('CONFIG_PROJECT_SETTINGS_INVALID');
    expect(error?.message).toContain(problem);
    expect(error?.hints.join('\n')).toContain(
      "export default defineConfig({ projectName: 'my-app', region: 'eu-west-1' }, ({ stage }) => ({ resources: { ... } }));"
    );
  });

  test('never runs the config: a file that throws and writes a marker on import is only read', async () => {
    const directory = project({});
    const marker = join(directory, 'executed.marker');
    writeFileSync(
      join(directory, 'stacktape.ts'),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nthrow new Error('project code ran');\nexport default defineConfig({ projectName: 'shop', region: 'eu-west-1' }, () => ({ resources: {} }));\n`
    );

    expect(await readProjectSettingsFile(join(directory, 'stacktape.ts'))).toEqual({
      projectName: 'shop',
      region: 'eu-west-1'
    });
    expect(existsSync(marker)).toBe(false);
  });

  test('rejects an unfollowable settings call without running the file', async () => {
    const directory = project({});
    const marker = join(directory, 'executed.marker');
    writeFileSync(
      join(directory, 'stacktape.ts'),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nconst wrap = (config) => config;\nexport default wrap(defineConfig({ region: 'eu-west-1' }, () => ({ resources: {} })));\n`
    );

    const error = await readProjectSettingsFile(join(directory, 'stacktape.ts')).then(
      () => undefined,
      (caught: unknown) => caught as { code: string }
    );
    expect(error?.code).toBe('CONFIG_PROJECT_SETTINGS_INVALID');
    expect(existsSync(marker)).toBe(false);
  });
});

describe('reading project settings from YAML and JSON', () => {
  test('reads top-level literal strings', async () => {
    const directory = project({
      'stacktape.yml': 'projectName: shop\nregion: eu-west-1\nresources: {}\n',
      'stacktape.json': '{ "projectName": "shop", "resources": {} }'
    });
    expect(await readProjectSettingsFile(join(directory, 'stacktape.yml'))).toEqual({
      projectName: 'shop',
      region: 'eu-west-1'
    });
    expect(await readProjectSettingsFile(join(directory, 'stacktape.json'))).toEqual({ projectName: 'shop' });
  });

  test.each([
    ['a directive', "projectName: $Secret('name')\n", '`projectName` must contain only lowercase letters'],
    ['a number', 'region: 42\n', '`region` must be a string.'],
    ['an object', 'region:\n  name: eu-west-1\n', '`region` must be a string.']
  ])('rejects %s', async (_name, yaml, problem) => {
    const directory = project({ 'stacktape.yml': yaml });
    await expect(readProjectSettingsFile(join(directory, 'stacktape.yml'))).rejects.toThrow(problem);
  });

  test('a config line never reaches a stream or an error, even when the YAML parser would warn about it', async () => {
    // A stand-in for an environment value in the config.
    const value = 'placeholder-environment-value-8910';
    const warning = project({
      'stacktape.yml': `projectName: shop\nresources:\n  api:\n    type: function\n    properties:\n      environment:\n        - name: DB\n          value: !Unknown ${value}\n`
    });
    const broken = project({ 'stacktape.yml': `projectName: shop\nresources: [${value}\n` });
    const written: string[] = [];
    const record = (...parts: unknown[]) => {
      written.push(parts.map(String).join(' '));
    };
    const spies = [
      spyOn(process, 'emitWarning').mockImplementation(record),
      spyOn(console, 'warn').mockImplementation(record),
      spyOn(console, 'error').mockImplementation(record),
      spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
        record(chunk);
        return true;
      })
    ];
    let error: unknown;
    try {
      expect(await readProjectSettingsFile(join(warning, 'stacktape.yml'))).toEqual({ projectName: 'shop' });
      error = await readProjectSettingsFile(join(broken, 'stacktape.yml')).then(
        () => undefined,
        (rejection: unknown) => rejection
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(written.join('\n')).not.toContain(value);
    expect(error).toBeInstanceOf(Error);
    expect(
      JSON.stringify({ message: (error as Error).message, data: (error as { data?: unknown }).data })
    ).not.toContain(value);
  });

  test('a format that cannot declare settings statically yields none', async () => {
    const directory = project({ 'stacktape.py': 'def main(): pass\n' });
    expect(await readProjectSettingsFile(join(directory, 'stacktape.py'))).toBeUndefined();
  });
});

describe('where settings come from and which commands take them', () => {
  test('locates the config like the CLI: --config against --cwd, otherwise the one stacktape.* file', () => {
    // The names Stacktape 3.7.1 discovered: a project with one of them is found as before.
    for (const name of ['stacktape.ts', 'stacktape.yml', 'stacktape.yaml', 'stacktape.js']) {
      const directory = project({ [name]: '', 'stacktape.json': '{}', 'stacktape.config.ts': '' });
      expect(locateConfigFile({ cwd: directory })).toEqual({ path: join(directory, name), explicit: false });
    }
    expect(locateConfigFile({ cwd: project({ 'README.md': '' }) })).toEqual({ path: undefined, explicit: false });
    const directory = project({ 'stacktape.yml': 'resources: {}\n', 'stacktape.ts': '' });
    expect(
      locateConfigFile({ cwd: '/', currentWorkingDirectory: directory, configPath: 'infra/stacktape.ts' }).path
    ).toBe(join(directory, 'infra/stacktape.ts'));
    // `--config` picks one of several files.
    expect(locateConfigFile({ cwd: directory, configPath: 'stacktape.yml' }).path).toBe(
      join(directory, 'stacktape.yml')
    );
  });

  test('several stacktape.* files are refused instead of ranked', () => {
    const directory = project({ 'stacktape.yml': 'resources: {}\n', 'stacktape.ts': '', 'stacktape.js': '' });
    let error: unknown;
    try {
      locateConfigFile({ cwd: directory });
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toMatchObject({
      code: 'CONFIG_FILE_AMBIGUOUS',
      data: { directory, candidates: ['stacktape.js', 'stacktape.ts', 'stacktape.yml'] }
    });
    expect((error as Error).message).toContain('stacktape.js, stacktape.ts, stacktape.yml');
  });

  test('an ambiguous config stops only commands that load it', async () => {
    const directory = project({ 'stacktape.yml': 'region: eu-west-1\nresources: {}\n', 'stacktape.ts': '' });
    expect((await readCommandProjectSettings({ command: 'deploy', cwd: directory })).error?.code).toBe(
      'CONFIG_FILE_AMBIGUOUS'
    );
    // A command that only takes the region from the config uses none of them; its explicit flags decide.
    expect(await readCommandProjectSettings({ command: 'secret:set', cwd: directory })).toEqual({ settings: {} });
  });

  test.each([
    ['deploy', ['projectName', 'region']],
    ['logs', ['projectName', 'region']],
    ['info:stack', ['projectName', 'region']],
    ['secret:set', ['region']],
    ['incidents', []],
    ['info:stacks', ['region']],
    ['init', []],
    ['help', []],
    ['login', []],
    ['mcp', []],
    ['dev:stop', []]
  ] as const)('%s takes %j from the config', (command, expected) => {
    expect(projectSettingsForCommand(command)).toEqual(expected);
  });

  test('a broken config stops only commands that load it', async () => {
    const directory = project({ 'stacktape.ts': 'export default defineConfig({ region: someRegion }, () => ({}));' });
    expect((await readCommandProjectSettings({ command: 'deploy', cwd: directory })).error?.code).toBe(
      'CONFIG_PROJECT_SETTINGS_INVALID'
    );
    expect(await readCommandProjectSettings({ command: 'secret:set', cwd: directory })).toEqual({ settings: {} });
  });
});
