import { describe, expect, test } from 'bun:test';
import { diffTemplate } from '@aws-cdk/cloudformation-diff';
import { describeRollbackForReplacements, findReplacements } from './replacements';

type Resources = Record<string, { Type: string; Properties: Record<string, unknown> }>;

const database = (properties: Record<string, unknown> = {}) => ({
  Type: 'AWS::RDS::DBInstance',
  Properties: { Engine: 'postgres', DBInstanceClass: 'db.t4g.micro', AllocatedStorage: '20', ...properties }
});

const taskDefinition = (image: string) => ({
  Type: 'AWS::ECS::TaskDefinition',
  Properties: { ContainerDefinitions: [{ Name: 'app', Image: image }] }
});

/** Plans the update from `deployed` to `next`, as `deploy` does with the local template diff. */
const planUpdate = (deployed: Resources, next: Resources) => {
  const replacements = findReplacements(
    diffTemplate({ Resources: deployed }, { Resources: next }),
    new Set(Object.keys(deployed))
  );
  return {
    ...replacements,
    notice: describeRollbackForReplacements({ ...replacements, mayReplaceIndirectly: false })
  };
};

describe('which resources an update replaces', () => {
  // The shared dev Console deploy of 3 Dec 2026 dropped `MultiAZ: false`; CloudFormation updated the database in place.
  test('a database whose Multi-AZ setting changes is updated in place, not replaced', () => {
    const plan = planUpdate(
      { MainDatabaseDbInstance: database({ MultiAZ: false }) },
      { MainDatabaseDbInstance: database() }
    );
    expect(plan.replaced).toEqual([]);
    expect(plan.conditional).toEqual([{ logicalId: 'MainDatabaseDbInstance', properties: ['MultiAZ'] }]);
    expect(plan.notice).toBe(
      'This deploy changes MultiAZ of MainDatabaseDbInstance. CloudFormation updates such a property in place and replaces the resource only when AWS cannot make the change. It replaces resources only in a deploy it may roll back, so if this deploy fails, it is rolled back.'
    );
  });

  test('a database with a new backup retention and maintenance window is not replaced either', () => {
    const plan = planUpdate(
      { Db: database({ MultiAZ: true, BackupRetentionPeriod: 1 }), Other: database() },
      {
        Db: database({ MultiAZ: true, BackupRetentionPeriod: 7, PreferredMaintenanceWindow: 'sun:03:00-sun:04:00' }),
        Other: database({ MultiAZ: true })
      }
    );
    expect(plan.replaced).toEqual([]);
    expect(plan.conditional).toEqual([
      { logicalId: 'Db', properties: ['BackupRetentionPeriod', 'PreferredMaintenanceWindow'] },
      { logicalId: 'Other', properties: ['MultiAZ'] }
    ]);
    expect(plan.notice).toStartWith(
      'This deploy changes BackupRetentionPeriod, PreferredMaintenanceWindow of Db; MultiAZ of Other.'
    );
  });

  test('a property AWS documents as "Update requires: Replacement" replaces the resource', () => {
    const plan = planUpdate({ Db: database({ DBName: 'app' }) }, { Db: database({ DBName: 'shop' }) });
    expect(plan.replaced).toEqual(['Db']);
    expect(plan.notice).toBe(
      'This deploy replaces Db. CloudFormation replaces resources only in a deploy it may roll back, so if this deploy fails, it is rolled back.'
    );
  });

  test('the notice names only the resources the update certainly replaces', () => {
    const plan = planUpdate(
      { ApiServerTaskDefinition: taskDefinition('app:1'), MainDatabaseDbInstance: database({ MultiAZ: false }) },
      { ApiServerTaskDefinition: taskDefinition('app:2'), MainDatabaseDbInstance: database() }
    );
    expect(plan.replaced).toEqual(['ApiServerTaskDefinition']);
    expect(plan.conditional).toEqual([{ logicalId: 'MainDatabaseDbInstance', properties: ['MultiAZ'] }]);
    expect(plan.notice).toBe(
      'This deploy replaces ApiServerTaskDefinition. CloudFormation replaces resources only in a deploy it may roll back, so if this deploy fails, it is rolled back.'
    );
  });

  test('an update of properties that never replace, and new resources, need no notice', () => {
    const plan = planUpdate(
      { Db: database() },
      { Db: database({ AllocatedStorage: '40' }), Task: taskDefinition('a') }
    );
    expect(plan).toEqual({ replaced: [], conditional: [], notice: undefined });
  });

  test('changed mappings, conditions or parameters may replace resources nobody can name', () => {
    expect(describeRollbackForReplacements({ replaced: [], conditional: [], mayReplaceIndirectly: true })).toBe(
      'This deploy changes template mappings, conditions or parameters, which can replace resources. CloudFormation replaces resources only in a deploy it may roll back, so if this deploy fails, it is rolled back.'
    );
  });
});
