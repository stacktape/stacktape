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
      { message: `region can't be "eu-nowhere-1".`, line: 1 },
      { message: "relational-databse isn't a resource type.", hint: 'Did you mean "relational-database"?', line: 4 },
      { message: "instanceSiz isn't a valid property here.", hint: 'Did you mean instanceSize?', line: 10 },
      { message: 'appDirectory is required.', line: 13 },
      { message: `name can't be "no".`, line: 17 }
    ]);
  });

  it('finds the line of a name nothing answers to, inside the resource that uses it', async () => {
    expect(
      await configProblems(
        'Referenced resource with name `mainDatabse` could not be resolved in the config (referenced from `app`).',
        { yaml: YAML }
      )
    ).toEqual([{ message: "There's no resource named mainDatabse.", line: 15 }]);
    expect(
      await configProblems('Unknown directive `Secrt`. Only built-in and registered custom directives can be used.', {
        yaml: YAML
      })
    ).toEqual([{ message: "$Secrt isn't a Stacktape directive.", line: 18 }]);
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
      { message: `region can't be "eu-nowhere-1".`, line: 3 },
      { message: 'Expected string', line: 5 }
    ]);
  });

  it('says what the schema says about a value or a part of a resource, without the path', async () => {
    const error = [
      'Resource `app` is invalid:',
      '• `.properties.appDirectory`: Expected `string`, received `number` (4)',
      '• `.properties.connectTo`: Expected `array`, received `string` at `.resources.app.properties.connectTo`',
      '• `/`: Unknown property `nme` at `.resources.app.properties.environment[0]`',
      '• `/`: Invalid type `"postgre"` at `.resources.mainDatabase.properties.engine`',
      '• `/`: Invalid configuration at `.resources.app.properties.environment`'
    ].join('\n');
    expect(await configProblems(error, { yaml: YAML })).toEqual([
      { message: '4 must be of type string, not number.', line: 13 },
      { message: 'This value must be of type array, not string.', line: 14 },
      { message: "nme isn't a valid property here.", line: 17 },
      { message: `"postgre" isn't a valid type here.`, line: 7 },
      { message: "This part of the file isn't valid.", line: 16 }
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
