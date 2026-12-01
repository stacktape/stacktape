/**
 * Real-AWS proof that Application Auto Scaling's `RegisterScalableTarget` honours the `aws:ResourceTag/stp:stack-name`
 * condition, which spend protection's lever 2 relies on (`TAG_CONDITION_ACTIONS` in `role-statements.ts`).
 *
 * IAM cannot name a scalable target by ARN in a template, so the `spend-stop` workflow may call
 * `RegisterScalableTarget` only on targets that carry its stack's tag. This scenario checks both halves with the same
 * statement that `allowOnResourcesTaggedWithStack` builds: a role is allowed on a target tagged with its stack's name,
 * and refused on a target tagged with a name that starts with it (`<stack>-eu`).
 *
 * It uses DynamoDB tables (1 read and 1 write unit each) as the scalable resources: cheaper and quicker than ECS
 * services, and the scalable-target ARN, the action and the condition key are the same for every namespace. It creates
 * two tables, their scalable targets, and one IAM role; it deletes them in `finally` and verifies that they are gone.
 * A run takes about two minutes and costs less than a cent.
 *
 * ```sh
 * export STP_AWS_SCALABLE_TARGET_TAG_CANARY_DEPLOY=1
 * export STP_AWS_SCALABLE_TARGET_TAG_CANARY_EXPECTED_ACCOUNT_ID='<12-digit account id>'
 * export STP_AWS_SCALABLE_TARGET_TAG_CANARY_PROFILE='<profile>'
 * export STP_AWS_SCALABLE_TARGET_TAG_CANARY_OWNER="local-tag-$(date -u +%s)"
 * export STP_AWS_SCALABLE_TARGET_TAG_CANARY_STATE_FILE="$(pwd)/.stacktape-scalable-target-tag-${STP_AWS_SCALABLE_TARGET_TAG_CANARY_OWNER}.json"
 * pnpm --filter @stacktape/cli run test:real-aws-scalable-target-tag-canary
 * ```
 */
import {
  ApplicationAutoScalingClient,
  DeregisterScalableTargetCommand,
  DescribeScalableTargetsCommand,
  RegisterScalableTargetCommand
} from '@aws-sdk/client-application-auto-scaling';
import {
  CreateTableCommand,
  DeleteTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  waitUntilTableExists,
  waitUntilTableNotExists
} from '@aws-sdk/client-dynamodb';
import {
  CreateRoleCommand,
  DeleteRoleCommand,
  DeleteRolePolicyCommand,
  GetRoleCommand,
  IAMClient,
  PutRolePolicyCommand
} from '@aws-sdk/client-iam';
import {
  AssumeRoleCommand,
  type AssumeRoleCommandOutput,
  GetCallerIdentityCommand,
  STSClient
} from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { tagNames } from '@stacktape/naming/tag-names';
import { writeFile } from 'node:fs/promises';
import {
  assert,
  type BaseState,
  isMissing,
  OWNER_TAG,
  readState,
  resolveCanaryOptions,
  sleep,
  writeState
} from './source-cli-canary';

type State = BaseState & {
  tables: string[];
  roleName: string;
  created: { tables: string[]; targets: string[]; role: boolean };
};

const PREFIX = 'STP_AWS_SCALABLE_TARGET_TAG_CANARY_';
const POLICY_NAME = 'scalable-target-tag-condition';

export const runScalableTargetTagCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveCanaryOptions(process.env, { prefix: PREFIX, projectPrefix: 'stp-tag-' });
  const credentials = fromIni({ profile: options.profile });
  const config = { credentials, region: options.region, maxAttempts: 6 };
  const dynamo = new DynamoDBClient(config);
  const autoScaling = new ApplicationAutoScalingClient(config);
  const iam = new IAMClient(config);
  const sts = new STSClient(config);
  const stackName = options.projectName;
  const ownTable = `${stackName}-own`;
  const otherTable = `${stackName}-other`;
  const state: State = {
    accountId: options.expectedAccountId,
    region: options.region,
    projectName: options.projectName,
    stage: 'tag',
    stackName,
    owner: options.owner,
    awsAccountName: 'local credentials',
    tables: [ownTable, otherTable],
    roleName: `${stackName}-probe`.slice(0, 64),
    created: { tables: [], targets: [], role: false }
  };
  const report: Record<string, unknown> = {
    kind: 'stacktape-scalable-target-tag-canary',
    startedAt: new Date().toISOString()
  };
  const resourceId = (table: string) => `table/${table}`;
  const dimension = 'dynamodb:table:ReadCapacityUnits';

  const cleanup = async (recorded: State) => {
    for (const table of recorded.created.targets) {
      await autoScaling
        .send(
          new DeregisterScalableTargetCommand({
            ServiceNamespace: 'dynamodb',
            ResourceId: resourceId(table),
            ScalableDimension: dimension
          })
        )
        .catch((error: unknown) => {
          if (!isMissing(error, ['ObjectNotFoundException'])) throw error;
        });
    }
    for (const table of recorded.created.tables) {
      const described = await dynamo.send(new DescribeTableCommand({ TableName: table })).catch(() => undefined);
      if (!described) continue;
      await dynamo.send(new DeleteTableCommand({ TableName: table }));
      await waitUntilTableNotExists({ client: dynamo, maxWaitTime: 300 }, { TableName: table });
    }
    if (recorded.created.role) {
      await iam
        .send(new DeleteRolePolicyCommand({ RoleName: recorded.roleName, PolicyName: POLICY_NAME }))
        .catch(() => undefined);
      await iam.send(new DeleteRoleCommand({ RoleName: recorded.roleName })).catch((error: unknown) => {
        if (!isMissing(error, ['NoSuchEntityException', 'NoSuchEntity'])) throw error;
      });
    }
    // Verify.
    for (const table of recorded.created.tables) {
      const left = await dynamo.send(new DescribeTableCommand({ TableName: table })).then(
        () => true,
        (error: unknown) => !isMissing(error, ['ResourceNotFoundException'])
      );
      assert(!left, `Table ${table} still exists.`);
    }
    const { ScalableTargets = [] } = await autoScaling.send(
      new DescribeScalableTargetsCommand({
        ServiceNamespace: 'dynamodb',
        ResourceIds: recorded.created.targets.map(resourceId)
      })
    );
    assert(!ScalableTargets.length || !recorded.created.targets.length, 'A scalable target is left.');
    const roleLeft = await iam.send(new GetRoleCommand({ RoleName: recorded.roleName })).then(
      () => true,
      (error: unknown) => !isMissing(error, ['NoSuchEntityException', 'NoSuchEntity'])
    );
    assert(!roleLeft, `Role ${recorded.roleName} still exists.`);
    return { tables: 'absent', targets: 'absent', role: 'absent' };
  };

  let bodyError: unknown;
  try {
    const identity = await sts.send(new GetCallerIdentityCommand({}));
    assert(identity.Account === options.expectedAccountId, `Credentials resolved to account ${identity.Account}.`);
    if (cleanupOnly) {
      report.cleanup = await cleanup(await readState<State>(options, stackName));
      return;
    }
    await writeState(options, state);
    // Two tables: one tagged as this stack's, one tagged as a stack whose name starts with this stack's name.
    for (const [table, stackTag] of [
      [ownTable, stackName],
      [otherTable, `${stackName}-eu`]
    ] as const) {
      state.created.tables.push(table);
      await writeState(options, state);
      await dynamo.send(
        new CreateTableCommand({
          TableName: table,
          AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
          KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
          ProvisionedThroughput: { ReadCapacityUnits: 1, WriteCapacityUnits: 1 },
          Tags: [{ Key: OWNER_TAG, Value: options.owner }]
        })
      );
      await waitUntilTableExists({ client: dynamo, maxWaitTime: 300 }, { TableName: table });
      state.created.targets.push(table);
      await writeState(options, state);
      await autoScaling.send(
        new RegisterScalableTargetCommand({
          ServiceNamespace: 'dynamodb',
          ResourceId: resourceId(table),
          ScalableDimension: dimension,
          MinCapacity: 1,
          MaxCapacity: 4,
          Tags: { [tagNames.stackName()]: stackTag, [OWNER_TAG]: options.owner }
        })
      );
    }
    // The statement `allowOnResourcesTaggedWithStack` builds, plus the reads and the table permissions both targets need.
    state.created.role = true;
    await writeState(options, state);
    await iam.send(
      new CreateRoleCommand({
        RoleName: state.roleName,
        AssumeRolePolicyDocument: JSON.stringify({
          Version: '2012-10-17',
          Statement: [{ Effect: 'Allow', Principal: { AWS: identity.Arn }, Action: 'sts:AssumeRole' }]
        }),
        Tags: [{ Key: OWNER_TAG, Value: options.owner }]
      })
    );
    await iam.send(
      new PutRolePolicyCommand({
        RoleName: state.roleName,
        PolicyName: POLICY_NAME,
        PolicyDocument: JSON.stringify({
          Version: '2012-10-17',
          Statement: [
            {
              Effect: 'Allow',
              Action: ['application-autoscaling:RegisterScalableTarget'],
              Resource: [
                `arn:aws:application-autoscaling:${options.region}:${options.expectedAccountId}:scalable-target/*`
              ],
              Condition: { StringEquals: { [`aws:ResourceTag/${tagNames.stackName()}`]: stackName } }
            },
            { Effect: 'Allow', Action: ['application-autoscaling:DescribeScalableTargets'], Resource: ['*'] },
            {
              Effect: 'Allow',
              Action: [
                'dynamodb:DescribeTable',
                'dynamodb:UpdateTable',
                'cloudwatch:DescribeAlarms',
                'cloudwatch:PutMetricAlarm'
              ],
              Resource: ['*']
            }
          ]
        })
      })
    );
    // IAM needs a moment before a new role can be assumed.
    let assumed: AssumeRoleCommandOutput | undefined;
    for (let attempt = 0; attempt < 12 && !assumed; attempt++) {
      await sleep(5000);
      assumed = await sts
        .send(
          new AssumeRoleCommand({
            RoleArn: `arn:aws:iam::${options.expectedAccountId}:role/${state.roleName}`,
            RoleSessionName: 'scalable-target-tag'
          })
        )
        .catch(() => undefined);
    }
    assert(assumed?.Credentials, 'The probe role could not be assumed.');
    const asRole = new ApplicationAutoScalingClient({
      region: options.region,
      credentials: {
        accessKeyId: assumed.Credentials.AccessKeyId!,
        secretAccessKey: assumed.Credentials.SecretAccessKey!,
        sessionToken: assumed.Credentials.SessionToken!
      }
    });
    const tryRegister = async (table: string) => {
      // The policy may need a few more seconds after the role became assumable.
      let outcome = 'unknown';
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          await asRole.send(
            new RegisterScalableTargetCommand({
              ServiceNamespace: 'dynamodb',
              ResourceId: resourceId(table),
              ScalableDimension: dimension,
              MinCapacity: 1,
              MaxCapacity: 2
            })
          );
          return 'allowed';
        } catch (error) {
          outcome = (error as { name?: string }).name ?? 'Error';
          if (outcome !== 'AccessDeniedException') throw error;
          if (table !== ownTable) return outcome;
          await sleep(5000);
        }
      }
      return outcome;
    };
    const own = await tryRegister(ownTable);
    const other = await tryRegister(otherTable);
    report.ownTag = own;
    report.prefixTag = other;
    assert(own === 'allowed', `RegisterScalableTarget on the target with this stack's tag: ${own}.`);
    assert(other === 'AccessDeniedException', `RegisterScalableTarget on the target of ${stackName}-eu: ${other}.`);
    const { ScalableTargets = [] } = await autoScaling.send(
      new DescribeScalableTargetsCommand({
        ServiceNamespace: 'dynamodb',
        ResourceIds: [resourceId(ownTable), resourceId(otherTable)]
      })
    );
    report.maxCapacity = Object.fromEntries(
      ScalableTargets.map(({ ResourceId, MaxCapacity }) => [ResourceId, MaxCapacity])
    );
    asRole.destroy();
  } catch (error) {
    bodyError = error;
  } finally {
    if (!cleanupOnly) {
      try {
        report.cleanup = await cleanup(state);
        state.cleanupVerifiedAt = new Date().toISOString();
        await writeState(options, state);
      } catch (error) {
        report.cleanup = { failed: String(error) };
        bodyError ??= error;
      }
    }
    report.result = bodyError ? 'failed' : 'passed';
    if (bodyError) report.error = String(bodyError);
    report.finishedAt = new Date().toISOString();
    console.info(JSON.stringify(report, null, 2));
    if (options.reportFile) await writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`);
    for (const client of [dynamo, autoScaling, iam, sts]) client.destroy();
  }
  if (bodyError) throw bodyError;
};

if (import.meta.main) {
  runScalableTargetTagCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
