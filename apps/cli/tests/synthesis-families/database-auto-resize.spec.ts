/**
 * `autoResize` on a relational database: what synthesis adds for it, that its roles reach only the stack's own
 * databases (and never delete them), that the size a database runs on feeds the template while it is on, and that a
 * stack without it keeps its template byte for byte.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { configManager } from '@domain-services/config-manager';
import { setFrozenInstanceClasses } from '@domain-services/stacktape-features/database-resize/deployed-sizes';
import type { AutoResizeSettings } from '@helper-lambdas/databaseResize/contract';
import { CliError } from '@utils/errors';
import { synthesizeFixture } from '../characterization/synthesis-fixture';

const fixturesDir = join(import.meta.dir, 'fixtures');

type Resource = { Type: string; Properties?: Record<string, any> };
const resource = (template: CloudFormationTemplate, logicalId: string) => template.Resources[logicalId] as Resource;
const roleOf = (template: CloudFormationTemplate, functionLogicalId: string) => {
  const role = resource(template, functionLogicalId).Properties!.Role as { 'Fn::GetAtt': [string, string] };
  return resource(template, role['Fn::GetAtt'][0]);
};
const statementsOf = (template: CloudFormationTemplate, functionLogicalId: string) =>
  (roleOf(template, functionLogicalId).Properties!.Policies as { PolicyDocument: { Statement: any[] } }[]).flatMap(
    ({ PolicyDocument }) => PolicyDocument.Statement
  );

const database = (properties: Record<string, unknown> = {}, engine: Record<string, unknown> = {}) => ({
  type: 'relational-database',
  properties: {
    credentials: { masterUserPassword: 'not-a-real-password-1' },
    engine: {
      type: 'postgres',
      properties: { version: '17', primaryInstance: { instanceSize: 'db.t4g.small' } },
      ...engine
    },
    ...properties
  }
});

const synthesize = (resources: Record<string, unknown>, command?: 'dev' | 'synth') =>
  synthesizeFixture({
    compiledConfig: { config: { resources }, transforms: {} } as never,
    workingDir: fixturesDir,
    ...(command && { command })
  });

afterEach(() => setFrozenInstanceClasses({}));

describe('a stack with autoResize on a database', () => {
  test('gets the database-resize workflow and the stage check, with the database in its settings', async () => {
    const template = await synthesize({
      main: database({ autoResize: { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' } })
    });
    expect(resource(template, 'StpDatabaseResizeFunction').Properties).toMatchObject({
      FunctionName: 'characterization-baseline-stp_databaseResize',
      DurableConfig: { ExecutionTimeout: 9 * 24 * 3600, RetentionPeriodInDays: 14 }
    });
    expect(resource(template, 'StpStageCheckFunction')).toBeDefined();
    const settings = configManager.stageSettings!.features['database-resize'] as unknown as AutoResizeSettings;
    expect(settings.databases).toEqual([
      expect.objectContaining({
        resourceName: 'main',
        kind: 'rds',
        engineType: 'postgres',
        databaseId: 'characterization-baseline-main',
        instanceIds: ['characterization-baseline-main'],
        smallest: 'db.t4g.micro',
        largest: 'db.t4g.medium',
        approval: 'production'
      })
    ]);
    expect(settings.databases[0]!.ladder.map(({ instanceClass }) => instanceClass)).toEqual([
      'db.t4g.micro',
      'db.t4g.small',
      'db.t4g.medium'
    ]);
    expect(settings.databases[0]!.ladder[0]).toMatchObject({ vcpu: 2, memoryGib: 1 });
    // The settings record is plain JSON with nothing secret in it.
    expect(JSON.stringify(settings)).not.toContain('not-a-real-password');
  });

  test("the workflow's role reaches the stack's own database by name, AWS's copies by the stack's tag, and never deletes the database", async () => {
    const template = await synthesize({
      main: database({ autoResize: { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' } })
    });
    const statements = statementsOf(template, 'StpDatabaseResizeFunction');
    const deny = statements.find(({ Effect, Action }) => Effect === 'Deny' && Action.includes('rds:DeleteDBInstance'));
    expect(deny).toEqual({
      Effect: 'Deny',
      Action: ['rds:DeleteDBInstance'],
      Resource: [{ 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MainDbInstance}' }]
    });
    const own = statements.find(
      ({ Action, Condition }) => Action.includes('rds:CreateBlueGreenDeployment') && !Condition
    )!;
    expect(own.Resource).toEqual([
      { 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:${MainDbInstance}' },
      { 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:pg:${MainDbParameterGroup}' },
      { 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:subgrp:${MainDbSubnetGroup}' }
    ]);
    const tagged = statements.find(({ Action, Condition }) => Action.includes('rds:DeleteDBInstance') && Condition)!;
    expect(tagged.Condition).toEqual({
      StringEquals: { 'aws:ResourceTag/stp:stack-name': 'characterization-baseline' }
    });
    expect(tagged.Resource).toEqual([
      { 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:db:*' },
      { 'Fn::Sub': 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:deployment:*' }
    ]);
    const tagging = statements.filter(({ Action }) => Action.includes('rds:AddTagsToResource'));
    expect(tagging.map(({ Condition }) => Condition)).toEqual([
      {
        StringEquals: { 'aws:ResourceTag/stp:stack-name': 'characterization-baseline' },
        StringEqualsIfExists: {
          'aws:RequestTag/stp:stack-name': 'characterization-baseline',
          'aws:RequestTag/stp:globally-unique-stack-hash': 'xxxxxxxx'
        }
      },
      {
        Bool: { 'rds:TagsFromRequest': 'false' },
        StringEquals: { 'aws:ResourceTag/stp:stack-name': 'characterization-baseline' }
      }
    ]);
    // Everything that changes something is one of these statements.
    const changing = statements
      .filter(({ Effect }) => Effect === 'Allow')
      .flatMap(({ Action }) => Action as string[])
      .filter(
        (action) => !/:(Get|List|Describe)/.test(action) && !/^(logs|s3|cloudwatch|lambda|cloudformation):/.test(action)
      );
    expect([...new Set(changing)].toSorted()).toEqual([
      'rds:AddTagsToResource',
      'rds:CreateBlueGreenDeployment',
      'rds:CreateDBInstanceReadReplica',
      'rds:DeleteBlueGreenDeployment',
      'rds:DeleteDBInstance',
      'rds:ModifyDBInstance',
      'rds:PromoteReadReplica',
      'rds:SwitchoverBlueGreenDeployment'
    ]);
    // The log groups RDS created for the copy and the previous instance, never the database's own.
    const logGroup = (pattern: string) => ({
      'Fn::Sub': `arn:\${AWS::Partition}:logs:\${AWS::Region}:\${AWS::AccountId}:log-group:/aws/rds/instance/${pattern}`
    });
    expect(statements.filter(({ Action }) => Action.includes('logs:DeleteLogGroup'))).toEqual([
      {
        Effect: 'Allow',
        Action: ['logs:DeleteLogGroup'],
        Resource: [logGroup('${MainDbInstance}-old*'), logGroup('${MainDbInstance}-green-*')]
      },
      { Effect: 'Deny', Action: ['logs:DeleteLogGroup'], Resource: [logGroup('${MainDbInstance}/*')] }
    ]);
    // Finding them: AWS has no resource type for DescribeLogGroups, so it is the account's.
    expect(
      statements.find(({ Action, Resource }) => Action.includes('logs:DescribeLogGroups') && Resource[0] === '*')
    ).toBeDefined();
    // The resize record, besides the foundation's records: read, and written only conditionally.
    const record = statements.filter(({ Resource }) => JSON.stringify(Resource).includes('database-resize-state.json'));
    expect(record.map(({ Action, Condition }) => [Action, Condition])).toEqual([
      [['s3:GetObject'], undefined],
      [['s3:PutObject'], { Null: { 's3:if-match': 'false' } }],
      [['s3:PutObject'], { Null: { 's3:if-none-match': 'false' } }]
    ]);
  });

  test("the stage's other databases carry the stack's tag too, so the role is denied every change to them", async () => {
    const template = await synthesize({
      main: database({ autoResize: { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' } }),
      reports: database(
        {},
        {
          properties: {
            version: '17',
            primaryInstance: { instanceSize: 'db.t4g.small' },
            readReplicas: [{ instanceSize: 'db.t4g.small' }]
          }
        }
      )
    });
    const denies = statementsOf(template, 'StpDatabaseResizeFunction').filter(({ Effect }) => Effect === 'Deny');
    const arn = (logicalId: string) => ({
      'Fn::Sub': `arn:\${AWS::Partition}:rds:\${AWS::Region}:\${AWS::AccountId}:db:\${${logicalId}}`
    });
    // The previous instance a resize of the other database kept carries the stack's tag too.
    const oldCopy = (logicalId: string) => ({
      'Fn::Sub': `arn:\${AWS::Partition}:rds:\${AWS::Region}:\${AWS::AccountId}:db:\${${logicalId}}-old*`
    });
    expect(denies).toEqual([
      { Effect: 'Deny', Action: ['rds:DeleteDBInstance'], Resource: [arn('MainDbInstance')] },
      {
        Effect: 'Deny',
        Action: [
          'rds:ModifyDBInstance',
          'rds:DeleteDBInstance',
          'rds:RebootDBInstance',
          'rds:CreateBlueGreenDeployment',
          'rds:CreateDBInstanceReadReplica',
          'rds:PromoteReadReplica',
          'rds:AddTagsToResource'
        ],
        Resource: [
          arn('ReportsDbInstance'),
          oldCopy('ReportsDbInstance'),
          arn('ReportsReplica0DbInstance'),
          oldCopy('ReportsReplica0DbInstance')
        ]
      },
      // Nor may it delete their log groups, whatever the pattern of its own allow matches.
      {
        Effect: 'Deny',
        Action: ['logs:DeleteLogGroup'],
        Resource: ['MainDbInstance', 'ReportsDbInstance', 'ReportsReplica0DbInstance'].map((logicalId) => ({
          'Fn::Sub': `arn:\${AWS::Partition}:logs:\${AWS::Region}:\${AWS::AccountId}:log-group:/aws/rds/instance/\${${logicalId}}/*`
        }))
      }
    ]);
    // Each denied instance is in the template.
    for (const logicalId of ['ReportsDbInstance', 'ReportsReplica0DbInstance'])
      expect(template.Resources[logicalId]).toBeDefined();
  });

  test('gives the stage check reads only', async () => {
    const template = await synthesize({
      main: database({ autoResize: { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' } })
    });
    const changing = statementsOf(template, 'StpStageCheckFunction')
      .flatMap(({ Action }) => Action as string[])
      .filter((action) => !/:(Get|List|Describe)/.test(action) && !action.startsWith('logs:'));
    // Writing its state record and starting runs, the foundation's; nothing of the database.
    expect(changing.filter((action) => action.startsWith('rds:'))).toEqual([]);
  });

  test('while it is on, the size the database runs on wins over instanceSize in the template', async () => {
    setFrozenInstanceClasses({ 'characterization-baseline-main': 'db.t4g.micro' });
    const template = await synthesize({
      main: database({ autoResize: { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' } })
    });
    expect(resource(template, 'MainDbInstance').Properties!.DBInstanceClass).toBe('db.t4g.micro');
  });

  test('a stack without autoResize keeps its template byte for byte, and `stacktape dev` adds nothing', async () => {
    const before = JSON.stringify(await synthesize({ main: database() }));
    const withFeature = await synthesize({
      main: database({ autoResize: { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' } })
    });
    expect(withFeature.Resources.StpDatabaseResizeFunction).toBeDefined();
    expect(JSON.stringify(await synthesize({ main: database() }))).toBe(before);
    const dev = await synthesize(
      { main: database({ autoResize: { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' } }) },
      'dev'
    );
    expect(dev.Resources.StpDatabaseResizeFunction).toBeUndefined();
  });

  test.each([
    [
      'bounds of two families',
      database({ autoResize: { smallest: 'db.t4g.micro', largest: 'db.r6g.large' } }),
      'sizes of one family'
    ],
    [
      'an instanceSize outside the bounds',
      database({ autoResize: { smallest: 'db.t4g.medium', largest: 'db.t4g.large' } }),
      'must be between'
    ],
    [
      'Aurora PostgreSQL, whose cache fills its memory',
      database(
        { autoResize: { smallest: 'db.t4g.medium', largest: 'db.t4g.large' } },
        { type: 'aurora-postgresql', properties: { version: '17', instances: [{ instanceSize: 'db.t4g.medium' }] } }
      ),
      'fills most of its memory with its cache'
    ],
    [
      'Aurora MySQL, whose cache fills its memory',
      database(
        { autoResize: { smallest: 'db.t4g.medium', largest: 'db.t4g.large' } },
        { type: 'aurora-mysql', properties: { version: '8.0', instances: [{ instanceSize: 'db.t4g.medium' }] } }
      ),
      'not with Aurora (`aurora-mysql`)'
    ],
    [
      'Aurora Serverless v2',
      database(
        { autoResize: { smallest: 'db.t4g.medium', largest: 'db.t4g.large' } },
        { type: 'aurora-postgresql-serverless-v2', properties: { version: '17' } }
      ),
      'changes its capacity by itself'
    ],
    [
      'a replica on another size',
      database(
        { autoResize: { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' } },
        {
          properties: {
            version: '17',
            primaryInstance: { instanceSize: 'db.t4g.small' },
            readReplicas: [{ instanceSize: 'db.t4g.micro' }]
          }
        }
      ),
      'must all start on one size'
    ]
  ])('refuses %s with a clear error', async (_label, main, message) => {
    const error = await synthesize({ main }).then(
      () => undefined,
      (caught: unknown) => caught as CliError
    );
    expect(error).toBeInstanceOf(CliError);
    expect(error!.message).toContain(message);
  });
});
