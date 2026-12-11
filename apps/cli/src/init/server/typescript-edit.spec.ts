import { describe, expect, it } from 'bun:test';
import {
  readTypescriptConfig,
  writeIntoTypescript,
  writeRegionIntoTypescript,
  writeStackSettingIntoTypescript
} from './typescript-edit';

const SOURCE = `import { RdsEnginePostgres, RelationalDatabase, WebService, defineConfig } from 'stacktape';

const shared = { minInstances: 1, maxInstances: 3 };

// My own notes.
export default defineConfig({ projectName: 'demo', region: 'eu-west-1' }, () => {
  const mainDatabase = new RelationalDatabase({
    engine: new RdsEnginePostgres({
      primaryInstance: {
        instanceSize: 'db.t4g.small', // small for now
      },
      version: '18',
    }),
    automatedBackupRetentionDays: 7,
  });
  const api = new WebService({
    resources: { cpu: 0.5, memory: 1024 },
    scaling: shared,
    ...extra(),
  });

  return {
    resources: {
      mainDatabase,
      api,
      worker: new WebService({
        port: process.env.PORT ? 1 : 2,
        storage: { autoscaling: { max: 100 } },
      }),
    },
  };
});
`;

const write = async (resource: string, ...writes: { path: string[]; value?: unknown }[]) =>
  writeIntoTypescript(await readTypescriptConfig(SOURCE), resource, writes);

describe('a setting written into an edited stacktape.ts', () => {
  it('changes a value where the file writes it, and nothing else', async () => {
    expect(
      await write('mainDatabase', {
        path: ['engine', 'properties', 'primaryInstance', 'instanceSize'],
        value: 'db.t4g.large'
      })
    ).toBe(SOURCE.replace("'db.t4g.small'", "'db.t4g.large'"));
  });

  it('adds a value that is not there, in the style of the object it goes into', async () => {
    expect(
      await write('mainDatabase', { path: ['engine', 'properties', 'primaryInstance', 'multiAz'], value: true })
    ).toBe(
      SOURCE.replace(
        "instanceSize: 'db.t4g.small', // small for now\n",
        "instanceSize: 'db.t4g.small', // small for now\n        multiAz: true,\n"
      )
    );
    expect(
      await write('mainDatabase', { path: ['accessibility'], value: { accessibilityMode: 'vpc', allow: ['a'] } })
    ).toBe(
      SOURCE.replace(
        'automatedBackupRetentionDays: 7,\n',
        "automatedBackupRetentionDays: 7,\n    accessibility: {\n      accessibilityMode: 'vpc',\n      allow: ['a'],\n    },\n"
      )
    );
    expect(await write('worker', { path: ['resources', 'cpu'], value: 1 })).toBe(
      SOURCE.replace(
        'storage: { autoscaling: { max: 100 } },\n',
        'storage: { autoscaling: { max: 100 } },\n        resources: {\n          cpu: 1,\n        },\n'
      )
    );
  });

  it('changes several values of an object on one line', async () => {
    expect(
      await write('api', { path: ['resources', 'cpu'], value: 1 }, { path: ['resources', 'memory'], value: 2048 })
    ).toBe(SOURCE.replace('{ cpu: 0.5, memory: 1024 }', '{ cpu: 1, memory: 2048 }'));
  });

  it('removes a value, and an object that leaves empty', async () => {
    expect(await write('mainDatabase', { path: ['automatedBackupRetentionDays'] })).toBe(
      SOURCE.replace('    automatedBackupRetentionDays: 7,\n', '')
    );
    expect(await write('worker', { path: ['storage', 'autoscaling', 'max'] })).toBe(
      SOURCE.replace('        storage: { autoscaling: { max: 100 } },\n', '')
    );
  });

  it('follows a name to the one object it stands for', async () => {
    // The caller runs the result: a shared object would change every resource that uses it.
    expect(await write('api', { path: ['scaling', 'maxInstances'], value: 5 })).toBe(
      SOURCE.replace('maxInstances: 3', 'maxInstances: 5')
    );
  });

  it('refuses a value the file does not write in one place', async () => {
    expect(await write('worker', { path: ['port'], value: 8080 })).toBeUndefined();
    expect(await write('api', { path: ['port'], value: 8080 })).toBeUndefined();
    expect(await write('nothing', { path: ['port'], value: 8080 })).toBeUndefined();
  });

  it('changes the region it declares', async () => {
    expect(writeRegionIntoTypescript(await readTypescriptConfig(SOURCE), 'us-east-1')).toBe(
      SOURCE.replace("'eu-west-1'", "'us-east-1'")
    );
    expect(
      writeRegionIntoTypescript(await readTypescriptConfig('export default defineConfig(() => ({}))'), 'us-east-1')
    ).toBeUndefined();
  });

  it('adds a setting of the whole stack and takes it out again', async () => {
    const path = ['stackConfig', 'sleep'];
    const on = writeStackSettingIntoTypescript(await readTypescriptConfig(SOURCE), [
      { path, value: { whenIdle: true } }
    ])!;
    expect(on).toMatch(/stackConfig: \{\s*sleep: \{\s*whenIdle: true,?\s*\},?\s*\},/);
    expect(writeStackSettingIntoTypescript(await readTypescriptConfig(on), [{ path }])).toBe(SOURCE);
  });
});
