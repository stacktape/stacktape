import { describe, expect, it } from 'bun:test';
import { configProblems, lineInYaml } from './config-check';

const YAML = `region: eu-west-1
resources:
  mainDatabase:
    type: relational-databse
    properties:
      engine:
        type: postgres
        properties:
          primaryInstance:
            instanceSiz: db.t4g.small
  app:
    type: nextjs-web
    properties:
      connectTo:
        - mainDatabse
      environment:
        - name: KEY
          value: $Secrt('key')
`;

describe('the problems a compile finds in an edited file', () => {
  it('names each one in a sentence, with its line and how to fix it', async () => {
    const error = [
      'The configuration is invalid.',
      '',
      '• `.region`: Invalid value `"eu-nowhere-1"`',
      '',
      'Resource `mainDatabase` is invalid:',
      '• `/`: Invalid resource type `"relational-databse"`',
      '      Hint: Did you mean `"relational-database"`? Valid types: `bucket`, `web-service`',
      '• `/`: Required property `.resources.mainDatabase.properties.engine.properties.primaryInstance.instanceSize` is missing (expected `string`)',
      '• `/`: Required property `.resources.app.properties.appDirectory` is missing (expected `string`)',
      '• `/`: Invalid value `"no"` at `.resources.app.properties.environment[0].name`'
    ].join('\n');
    expect(await configProblems(error, { yaml: YAML })).toEqual([
      { message: 'region cannot be "eu-nowhere-1".', line: 1 },
      { message: 'relational-databse is not a resource type.', hint: 'Did you mean "relational-database"?', line: 4 },
      { message: 'instanceSiz is not a property Stacktape knows.', hint: 'Did you mean instanceSize?', line: 10 },
      { message: 'appDirectory is missing.', line: 13 },
      { message: 'name cannot be "no".', line: 17 }
    ]);
  });

  it('finds the line of a name nothing answers to, inside the resource that uses it', async () => {
    expect(
      await configProblems(
        'Referenced resource with name `mainDatabse` could not be resolved in the config (referenced from `app`).',
        { yaml: YAML }
      )
    ).toEqual([{ message: 'There is no resource called mainDatabse.', line: 15 }]);
    expect(
      await configProblems('Unknown directive `Secrt`. Only built-in and registered custom directives can be used.', {
        yaml: YAML
      })
    ).toEqual([{ message: '$Secrt is not a directive Stacktape knows.', line: 18 }]);
  });

  it('points at the same place in TypeScript', async () => {
    const typescript = `import { NextjsWeb, defineConfig } from 'stacktape';

export default defineConfig({ projectName: 'a', region: 'eu-nowhere-1' }, () => {
  const app = new NextjsWeb({
    appDirectory: 4,
  });

  return { resources: { app } };
});
`;
    const error =
      'The configuration is invalid.\n\n• `.region`: Invalid value `"eu-nowhere-1"`\n\nResource `app` is invalid:\n• `.properties.appDirectory`: Expected string';
    expect(await configProblems(error, { yaml: '', typescript })).toEqual([
      { message: 'region cannot be "eu-nowhere-1".', line: 3 },
      { message: 'Expected string', line: 5 }
    ]);
  });

  it('says the whole sentence when it cannot tell what it is about', async () => {
    expect(await configProblems('Something else broke.', { yaml: YAML })).toEqual([
      { message: 'Something else broke.' }
    ]);
  });
});

describe('lineInYaml', () => {
  it('goes as deep as the file does', () => {
    expect(lineInYaml(YAML, ['resources', 'app', 'properties', 'connectTo', '0'])).toBe(15);
    expect(lineInYaml(YAML, ['resources', 'app', 'properties', 'missing'])).toBe(13);
    expect(lineInYaml(YAML, ['nothing'])).toBeUndefined();
  });
});
