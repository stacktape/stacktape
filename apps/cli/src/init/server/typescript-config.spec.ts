import { describe, expect, test } from 'bun:test';
import { convertYamlToTypescript } from '@stacktape/config-authoring/converter';
import { parse as parseYaml } from 'yaml';
import { evaluateTypescriptConfig } from './typescript-config';

const YAML = `projectName: saas-starter
region: us-east-1
resources:
  mainDatabase:
    type: relational-database
    properties:
      credentials:
        masterUserName: stacktape
        masterUserPassword: $Secret('saas-starter-mainDatabase.password')
      engine:
        type: postgres
        properties:
          primaryInstance:
            instanceSize: db.t4g.micro
          version: "18"
  app:
    type: nextjs-web
    properties:
      appDirectory: .
      environment:
        - name: POSTGRES_URL
          value: $ResourceParam('mainDatabase', 'connectionString')
      connectTo:
        - mainDatabase
`;

const evaluate = (source: string) =>
  evaluateTypescriptConfig({ source, projectName: 'saas-starter', region: 'us-east-1' });

describe('evaluateTypescriptConfig', () => {
  test('a generated stacktape.ts evaluates to the configuration it was generated from', async () => {
    const result = await evaluate(convertYamlToTypescript(YAML));
    expect('yaml' in result).toBe(true);
    if (!('yaml' in result)) return;
    const config = parseYaml(result.yaml) as { resources: Record<string, { type: string; properties: unknown }> };
    expect(Object.keys(config.resources)).toEqual(['mainDatabase', 'app']);
    expect(config.resources.mainDatabase!.type).toBe('relational-database');
    expect(JSON.stringify(config.resources.app)).toContain("$ResourceParam('mainDatabase', 'connectionString')");
  });

  test('an edit shows in the configuration', async () => {
    const source = convertYamlToTypescript(YAML).replace('db.t4g.micro', 'db.t4g.small');
    const result = await evaluate(source);
    expect('yaml' in result && result.yaml).toContain('db.t4g.small');
  });

  test('a syntax error says what and on which line', async () => {
    const source = convertYamlToTypescript(YAML).replace('appDirectory:', 'appDirectory');
    const result = await evaluate(source);
    expect(result).toMatchObject({ error: expect.any(String), line: expect.any(Number) });
  });

  test('a loop that never ends fails the evaluation instead of stalling the wizard', async () => {
    const started = Date.now();
    const result = await evaluate(
      "import { defineConfig } from 'stacktape';\nexport default defineConfig(() => { while (true) {} });\n"
    );
    expect(result).toMatchObject({ error: expect.stringContaining("Couldn't finish running the file") });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('another import is refused with the reason', async () => {
    const result = await evaluate("import { readFileSync } from 'node:fs';\nexport default readFileSync;\n");
    expect(result).toMatchObject({ error: expect.stringContaining("Couldn't import 'node:fs'") });
  });

  test('settings the CLI cannot read without running the file are refused, as a deploy would refuse them', async () => {
    const source = convertYamlToTypescript(YAML).replace('region: "us-east-1"', 'region: process.env.REGION');
    expect(source).toContain('process.env.REGION');
    const result = await evaluate(source);
    expect(result).toEqual({
      error: 'region must be a plain string, not process.env.REGION. Stacktape reads it before running the file.'
    });
  });

  const CLASSES = "import { HttpApiGateway, WebService, defineConfig } from 'stacktape';\n";
  test.each([
    [
      "defineConfig({ projectName: 'My App' }, () => ({ resources: {} }))",
      "projectName can't be My App. Use only lowercase letters, numbers and dashes."
    ],
    [
      "defineConfig({ projectName: '' }, () => ({ resources: {} }))",
      "projectName can't be ''. Use only lowercase letters, numbers and dashes."
    ],
    [
      "defineConfig({ region: 'europe' }, () => ({ resources: {} }))",
      "region can't be europe. Use a supported AWS region like eu-west-1."
    ],
    [
      "defineConfig({ stage: 'dev' }, () => ({ resources: {} }))",
      "stage isn't allowed in the defineConfig settings object. Only projectName and region go there."
    ],
    [
      'defineConfig({ ...shared }, () => ({ resources: {} }))',
      "...shared isn't supported in the defineConfig settings object. Write each setting as name: 'value'."
    ],
    [
      "defineConfig({ region: 'eu-west-1', region: 'eu-west-1' }, () => ({ resources: {} }))",
      'region is set twice in defineConfig. Remove one.'
    ],
    [
      'defineConfig(settings, () => ({ resources: {} }))',
      'Write the first argument of defineConfig as an inline object. Stacktape reads it before running the file.'
    ],
    [
      "defineConfig({ region: 'eu-west-1' }, () => ({ resources: {} }), 1)",
      'defineConfig takes only the settings object and the config function. Remove any extra arguments.'
    ],
    [
      "[defineConfig({ region: 'eu-west-1' }, () => ({ resources: {} }))]",
      "Couldn't find defineConfig(...) as the default export. Export it directly or assign it to a top-level const first."
    ],
    [
      "defineConfig({ region: 'eu-west-1' })",
      'The second argument of defineConfig must be a config function. Use defineConfig(settings, () => ({ ... })).'
    ],
    [
      "defineConfig(() => ({ resources: {} }), { region: 'eu-west-1' })",
      'The defineConfig arguments are swapped. Pass the settings object first and the config function second.'
    ],
    [
      "defineConfig(() => ({ projectName: 'a', region: 'eu-west-1', resources: {} }))",
      "Move projectName and region from the config function's return value into the first argument of defineConfig."
    ],
    ['defineConfig(() => {})', 'The config function must return a config object. Check for a missing return.'],
    ["'text'", "The default export isn't a Stacktape config. Export defineConfig(...) instead."],
    [
      'defineConfig(() => ({ resources: { web: new WebService({ connectTo: [api] }) } }))',
      "Your config references a resource that's missing from return { resources: { ... } }. Add it to resources."
    ],
    [
      'defineConfig(() => ({ resources: { one: api, two: api } }))',
      "The same resource is listed under 'one' and 'two' in resources. Remove one."
    ],
    [
      'defineConfig(() => ({ resources: { api, web: new WebService({ appDirectory: `${api.url}/x` }) } }))',
      "Couldn't convert a resource property to a string because its value isn't known until deploy. Pass the property directly instead."
    ],
    [
      'defineConfig(() => ({ resources: { web: new WebService({ appDirectory: () => 1 }) } }))',
      'Your config can only use plain values. Replace the Function at resources.web.properties.appDirectory.'
    ],
    [
      'defineConfig(() => ({ resources: { web: new WebService({ transforms: { WebLogGroup: (x) => x } }) } }))',
      "The wizard can't show transforms on WebLogGroup. They work outside the wizard, but remove them to continue here."
    ],
    [
      'defineConfig(() => ({ resources: {}, finalTransform: (x) => x }))',
      "The wizard can't show finalTransform. It works outside the wizard, but remove it to continue here."
    ]
  ])('%s is refused in the words of the wizard', async (exported, error) => {
    const result = await evaluate(`${CLASSES}const api = new HttpApiGateway({});\nexport default ${exported};\n`);
    expect(result).toMatchObject({ error });
  });

  test('a file without a default export says so', async () => {
    const result = await evaluate("import { defineConfig } from 'stacktape';\nexport const config = 1;\n");
    expect(result).toMatchObject({ error: expect.stringContaining('no default export') });
  });
});
