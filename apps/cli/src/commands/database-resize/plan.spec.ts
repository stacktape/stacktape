import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import { describe, expect, test } from 'bun:test';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { describeSizeChange } from './output';
import {
  chooseResizeMode,
  describeDatabaseTemplateChange,
  isKnownNonProductionStage,
  resizePlanFromConfig
} from './plan';

const database = (engine: StpRelationalDatabase['engine']): StpRelationalDatabase => ({
  name: 'mainDb',
  type: 'relational-database',
  configParentResourceType: 'relational-database',
  nameChain: ['mainDb'],
  credentials: { masterUserPassword: 'x' },
  engine
});

const deployed = (logicalIds: Record<string, string>) =>
  Object.entries(logicalIds).map(([LogicalResourceId, PhysicalResourceId]) => ({
    LogicalResourceId,
    PhysicalResourceId
  }));

describe('the resize plan of a database in the config', () => {
  test('RDS: the primary and each deployed replica with the sizes from the config', () => {
    const plan = resizePlanFromConfig({
      database: database({
        type: 'postgres',
        properties: {
          version: '18.3',
          primaryInstance: { instanceSize: 'db.t4g.small' },
          readReplicas: [{ instanceSize: 'db.t4g.micro' }, { instanceSize: 'db.t4g.micro' }]
        }
      }),
      stackResources: deployed({
        [cfLogicalNames.dbInstance('mainDb')]: 'app-prod-maindb',
        [cfLogicalNames.dbReplica('mainDb', 0)]: 'app-prod-maindb-rep0'
      })
    });
    // The second replica is new in the config: CloudFormation creates it, so it is not part of the resize.
    expect(plan).toEqual({
      kind: 'rds',
      resourceName: 'mainDb',
      instanceId: 'app-prod-maindb',
      targetClass: 'db.t4g.small',
      replicas: [{ instanceId: 'app-prod-maindb-rep0', targetClass: 'db.t4g.micro' }]
    });
  });

  test('Aurora with fixed sizes: one target per instance, no capacity range', () => {
    const plan = resizePlanFromConfig({
      database: database({
        type: 'aurora-postgresql',
        properties: {
          version: '17.9',
          instances: [{ instanceSize: 'db.t4g.large' }, { instanceSize: 'db.t4g.medium' }]
        }
      }),
      stackResources: deployed({
        [cfLogicalNames.auroraDbCluster('mainDb')]: 'app-prod-maindb',
        [cfLogicalNames.auroraDbInstance('mainDb', 0)]: 'app-prod-maindb-0',
        [cfLogicalNames.auroraDbInstance('mainDb', 1)]: 'app-prod-maindb-1'
      })
    });
    expect(plan).toEqual({
      kind: 'aurora',
      resourceName: 'mainDb',
      clusterId: 'app-prod-maindb',
      instances: [
        { instanceId: 'app-prod-maindb-0', targetClass: 'db.t4g.large' },
        { instanceId: 'app-prod-maindb-1', targetClass: 'db.t4g.medium' }
      ]
    });
  });

  test('Aurora Serverless v2: every instance is db.serverless, with the capacity range the template would use', () => {
    const stackResources = deployed({
      [cfLogicalNames.auroraDbCluster('mainDb')]: 'app-prod-maindb',
      [cfLogicalNames.auroraDbInstance('mainDb', 0)]: 'app-prod-maindb-0'
    });
    expect(
      resizePlanFromConfig({
        database: database({
          type: 'aurora-postgresql-serverless-v2',
          properties: { version: '17.9', minCapacity: 0.5, maxCapacity: 4 }
        }),
        stackResources
      })
    ).toMatchObject({
      instances: [{ instanceId: 'app-prod-maindb-0', targetClass: 'db.serverless' }],
      serverlessV2Scaling: { minCapacity: 0.5, maxCapacity: 4 }
    });
    expect(
      resizePlanFromConfig({
        database: database({ type: 'aurora-postgresql-serverless-v2', properties: { version: '17.9' } }),
        stackResources
      })
    ).toMatchObject({ serverlessV2Scaling: { minCapacity: 0, maxCapacity: 10 } });
  });

  test('a database that is not deployed yet has no plan', () => {
    expect(
      resizePlanFromConfig({
        database: database({
          type: 'postgres',
          properties: { version: '18.3', primaryInstance: { instanceSize: 'db.t4g.small' } }
        }),
        stackResources: []
      })
    ).toBeUndefined();
  });
});

describe('what a deploy changes of a database', () => {
  const instanceId = cfLogicalNames.dbInstance('mainDb');
  const parameterGroupId = cfLogicalNames.dbInstanceParameterGroup('mainDb');
  const template = (
    instance: Record<string, unknown>,
    more: Record<string, { Type: string; Properties?: Record<string, unknown> }> = {}
  ): CloudFormationTemplate =>
    ({
      Resources: {
        [instanceId]: {
          Type: 'AWS::RDS::DBInstance',
          DeletionPolicy: 'Delete',
          Properties: { DBInstanceClass: 'db.t4g.micro', AllocatedStorage: '20', EngineVersion: '18.3', ...instance }
        },
        [parameterGroupId]: { Type: 'AWS::RDS::DBParameterGroup', Properties: { Family: 'postgres18' } },
        Api: { Type: 'AWS::Lambda::Function', Properties: { MemorySize: 512 } },
        ...more
      }
    }) as unknown as CloudFormationTemplate;
  const change = (oldTemplate: CloudFormationTemplate, newTemplate: CloudFormationTemplate) =>
    describeDatabaseTemplateChange({ databaseName: 'mainDb', oldTemplate, newTemplate });

  test('only the size: other resources of the stack may change freely', () => {
    const next = template(
      { DBInstanceClass: 'db.t4g.small' },
      { Api: { Type: 'AWS::Lambda::Function', Properties: { MemorySize: 1024 } } }
    );
    expect(change(template({}), next)).toEqual({ changesSize: true, otherChanges: [] });
  });

  test('members that are undefined in the new template are no change', () => {
    const next = template({
      DBInstanceClass: 'db.t4g.small',
      LicenseModel: undefined,
      Tags: [{ Key: 'a', Value: undefined }]
    });
    const previous = template({ Tags: [{ Key: 'a' }] });
    expect(change(previous, next)).toEqual({ changesSize: true, otherChanges: [] });
  });

  test('nothing of the database', () => {
    expect(change(template({}), template({}))).toEqual({ changesSize: false, otherChanges: [] });
  });

  test('the size together with storage, version or parameters is not a size-only change', () => {
    expect(change(template({}), template({ DBInstanceClass: 'db.t4g.small', AllocatedStorage: '50' }))).toEqual({
      changesSize: true,
      otherChanges: [`${instanceId}.AllocatedStorage`]
    });
    expect(
      change(
        template({}),
        template(
          { DBInstanceClass: 'db.t4g.small' },
          { [parameterGroupId]: { Type: 'AWS::RDS::DBParameterGroup', Properties: { Family: 'postgres17' } } }
        )
      )
    ).toEqual({ changesSize: true, otherChanges: [`${parameterGroupId}.Family`] });
  });

  test('a replica that is added or removed in the same deploy is not a size-only change', () => {
    const replicaId = cfLogicalNames.dbReplica('mainDb', 0);
    const withReplica = template(
      { DBInstanceClass: 'db.t4g.small' },
      { [replicaId]: { Type: 'AWS::RDS::DBInstance', Properties: { DBInstanceClass: 'db.t4g.micro' } } }
    );
    expect(change(template({}), withReplica)).toEqual({ changesSize: true, otherChanges: [`${replicaId} is added`] });
    expect(change(withReplica, template({}))).toEqual({ changesSize: true, otherChanges: [`${replicaId} is removed`] });
  });

  test('Aurora fixed size to Serverless v2 and back: the class and the capacity range are the size', () => {
    const clusterId = cfLogicalNames.auroraDbCluster('mainDb');
    const memberId = cfLogicalNames.auroraDbInstance('mainDb', 0);
    const aurora = (instanceClass: string, scaling?: Record<string, number>) =>
      ({
        Resources: {
          [clusterId]: {
            Type: 'AWS::RDS::DBCluster',
            Properties: {
              Engine: 'aurora-postgresql',
              ...(scaling ? { ServerlessV2ScalingConfiguration: scaling } : {})
            }
          },
          [memberId]: { Type: 'AWS::RDS::DBInstance', Properties: { DBInstanceClass: instanceClass } }
        }
      }) as unknown as CloudFormationTemplate;
    const fixed = aurora('db.t4g.medium');
    const serverless = aurora('db.serverless', { MinCapacity: 0.5, MaxCapacity: 4 });
    expect(change(fixed, serverless)).toEqual({ changesSize: true, otherChanges: [] });
    expect(change(serverless, fixed)).toEqual({ changesSize: true, otherChanges: [] });
    // A new capacity range alone is not a change of size; CloudFormation applies it without a restart.
    expect(change(serverless, aurora('db.serverless', { MinCapacity: 1, MaxCapacity: 8 }))).toEqual({
      changesSize: false,
      otherChanges: []
    });
  });
});

describe('who decides how the database is resized', () => {
  const base = { flag: undefined, canAsk: true, autoConfirm: false, knownNonProduction: false } as const;

  test('the flag decides everywhere, without a question', () => {
    expect(chooseResizeMode({ ...base, flag: 'short-pause', canAsk: false })).toBe('short-pause');
    expect(chooseResizeMode({ ...base, flag: 'plain' })).toBe('plain');
  });

  test('a deploy that cannot ask keeps resizing the plain way, as before', () => {
    expect(chooseResizeMode({ ...base, canAsk: false })).toBe('plain');
    expect(chooseResizeMode({ ...base, canAsk: false, autoConfirm: true })).toBe('plain');
  });

  test('in a terminal it asks, and on a stage not known to be non-production --yes does not answer', () => {
    expect(chooseResizeMode(base)).toBe('ask');
    expect(chooseResizeMode({ ...base, autoConfirm: true })).toBe('ask');
    expect(chooseResizeMode({ ...base, knownNonProduction: true })).toBe('ask');
    expect(chooseResizeMode({ ...base, knownNonProduction: true, autoConfirm: true })).toBe('plain');
  });

  test.each([
    ['staging', undefined, undefined, true],
    ['pr-42', undefined, undefined, true],
    ['production', undefined, undefined, false],
    // A name that says nothing counts as production.
    ['main', undefined, undefined, false],
    ['acme', undefined, undefined, false],
    ['main', 'non-production', undefined, true],
    ['staging', 'production', undefined, false],
    ['main', undefined, 'non-production', true],
    ['dev', undefined, 'production', false]
  ] as const)(
    'stage %s (config %s, Console %s) is known non-production: %s',
    (stageName, explicit, console, expected) => {
      expect(isKnownNonProductionStage({ stageName, explicitStageType: explicit, consoleStageType: console })).toBe(
        expected
      );
    }
  );
});

describe('how a size change is written', () => {
  test('one pair when every instance changes the same way, otherwise one per instance', () => {
    expect(describeSizeChange({ a: 'db.t4g.micro' }, { a: 'db.t4g.small' })).toBe('db.t4g.micro → db.t4g.small');
    expect(
      describeSizeChange({ a: 'db.t4g.medium', b: 'db.t4g.medium' }, { a: 'db.serverless', b: 'db.serverless' })
    ).toBe('db.t4g.medium → db.serverless');
    expect(describeSizeChange({ a: 'db.t4g.micro', b: 'db.t4g.small' }, { a: 'db.t4g.small', b: 'db.t4g.small' })).toBe(
      'db.t4g.micro → db.t4g.small'
    );
    expect(
      describeSizeChange({ a: 'db.t4g.micro', b: 'db.t4g.small' }, { a: 'db.t4g.small', b: 'db.t4g.medium' })
    ).toBe('a: db.t4g.micro → db.t4g.small, b: db.t4g.small → db.t4g.medium');
  });
});
