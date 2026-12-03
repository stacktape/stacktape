/**
 * Does CloudFormation's RDS handler change an instance's size when the template names another size than the instance
 * runs on, and the template's size itself does not change? A resize outside CloudFormation relies on "no": after
 * `stacktape database resize`, or a deploy with `--database-resize short-pause` that fails and rolls back, the template
 * names another size than the database runs on.
 *
 * One db.t4g.micro PostgreSQL instance (single-AZ) in a plain CloudFormation stack, resized outside CloudFormation to
 * db.t4g.small as `stacktape database resize` would. Then three stack updates, the template still naming db.t4g.micro:
 *
 * A. an update that changes nothing of the database (an SSM parameter);
 * B. an update that changes another property of the database (its backup retention);
 * C. an update that changes the database, then fails on a later resource, so CloudFormation rolls it back.
 *
 * After each one the instance must still run on db.t4g.small, and RDS must show no change of the size. The stack is
 * deleted in `finally`, and the deletion is verified. Opt-in, like every live AWS script:
 *
 *   STP_AWS_RDS_CLASS_PROBE_DEPLOY=1 STP_AWS_RDS_CLASS_PROBE_EXPECTED_ACCOUNT_ID=<id> \
 *   STP_AWS_RDS_CLASS_PROBE_PROFILE=<profile> STP_AWS_RDS_CLASS_PROBE_OWNER=<owner> \
 *   STP_AWS_RDS_CLASS_PROBE_STATE_FILE=<absolute path> bun scripts/real-aws/rds-template-class-probe.ts [--cleanup-only]
 */
import {
  CloudFormationClient,
  CreateStackCommand,
  DeleteStackCommand,
  DescribeStackEventsCommand,
  UpdateStackCommand
} from '@aws-sdk/client-cloudformation';
import {
  DescribeDBInstanceAutomatedBackupsCommand,
  DescribeDBInstancesCommand,
  DescribeDBSnapshotsCommand,
  DescribeEventsCommand,
  ModifyDBInstanceCommand,
  RDSClient
} from '@aws-sdk/client-rds';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { assert, describeStack, sleep } from './source-cli-canary';

const PREFIX = 'STP_AWS_RDS_CLASS_PROBE_';
const MINUTE = 60_000;
const TEMPLATE_CLASS = 'db.t4g.micro';
const RUNNING_CLASS = 'db.t4g.small';

type State = { run: string; region: string; owner: string; stackName: string; instanceId: string };

const options = () => {
  const env = process.env;
  assert(env[`${PREFIX}DEPLOY`] === '1', `Refusing to change AWS without explicit opt-in. Set ${PREFIX}DEPLOY=1.`);
  const expectedAccountId = env[`${PREFIX}EXPECTED_ACCOUNT_ID`]?.trim() ?? '';
  assert(/^\d{12}$/.test(expectedAccountId), `${PREFIX}EXPECTED_ACCOUNT_ID must be the exact 12-digit account id.`);
  const profile = env[`${PREFIX}PROFILE`]?.trim() ?? '';
  assert(/^[\w.-]{1,64}$/.test(profile), `${PREFIX}PROFILE must name the exact local AWS profile.`);
  const owner = env[`${PREFIX}OWNER`]?.trim() ?? '';
  assert(/^[\w.:-]{1,128}$/.test(owner), `${PREFIX}OWNER must identify this run.`);
  const stateFile = env[`${PREFIX}STATE_FILE`]?.trim() ?? '';
  assert(isAbsolute(stateFile), `${PREFIX}STATE_FILE must be an absolute path.`);
  return { expectedAccountId, profile, owner, stateFile, region: env[`${PREFIX}REGION`]?.trim() || 'eu-west-1' };
};

/** The stack: the instance, a marker parameter, and for case C a parameter that fails after the database changed. */
const template = ({
  backupRetention,
  marker,
  markerName,
  failAfterDatabase = false
}: {
  backupRetention: number;
  marker: string;
  markerName: string;
  failAfterDatabase?: boolean;
}) =>
  JSON.stringify({
    AWSTemplateFormatVersion: '2010-09-09',
    Parameters: { Password: { Type: 'String', NoEcho: true }, InstanceId: { Type: 'String' } },
    Resources: {
      Database: {
        Type: 'AWS::RDS::DBInstance',
        DeletionPolicy: 'Delete',
        UpdateReplacePolicy: 'Delete',
        Properties: {
          DBInstanceIdentifier: { Ref: 'InstanceId' },
          Engine: 'postgres',
          EngineVersion: '17',
          DBInstanceClass: TEMPLATE_CLASS,
          AllocatedStorage: '20',
          StorageType: 'gp3',
          MasterUsername: 'probe',
          MasterUserPassword: { Ref: 'Password' },
          BackupRetentionPeriod: backupRetention,
          DeleteAutomatedBackups: true,
          MultiAZ: false,
          PubliclyAccessible: false,
          DeletionProtection: false
        }
      },
      Marker: { Type: 'AWS::SSM::Parameter', Properties: { Type: 'String', Name: markerName, Value: marker } },
      ...(failAfterDatabase && {
        // Created after the database was updated, and never signalled: it times out, and the update rolls back.
        // CloudFormation's checks before an update cannot see this coming, unlike a conflicting name.
        FailingHandle: { Type: 'AWS::CloudFormation::WaitConditionHandle' },
        Failing: {
          Type: 'AWS::CloudFormation::WaitCondition',
          DependsOn: 'Database',
          Properties: { Handle: { Ref: 'FailingHandle' }, Timeout: '1' }
        }
      })
    }
  });

const main = async () => {
  const cleanupOnly = process.argv.includes('--cleanup-only');
  const { expectedAccountId, profile, owner, stateFile, region } = options();
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 8 };
  const cloudFormation = new CloudFormationClient(config);
  const rds = new RDSClient(config);
  const account = (await new STSClient(config).send(new GetCallerIdentityCommand({}))).Account;
  assert(account === expectedAccountId, `The credentials belong to ${account}, not ${expectedAccountId}.`);

  const state: State = await readFile(stateFile, 'utf8')
    .then((body) => JSON.parse(body) as State)
    .catch(() => {
      assert(!cleanupOnly, `There is no state file at ${stateFile}: nothing to clean up.`);
      const run = randomBytes(3).toString('hex');
      return { run, region, owner, stackName: `stp-rds-class-probe-${run}`, instanceId: `stp-rds-class-probe-${run}` };
    });
  await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  console.info(
    `State: ${stateFile}\nCleanup: ${PREFIX}DEPLOY=1 ${PREFIX}EXPECTED_ACCOUNT_ID=${expectedAccountId} ${PREFIX}PROFILE=${profile} ${PREFIX}OWNER=${owner} ${PREFIX}STATE_FILE=${stateFile} bun scripts/real-aws/rds-template-class-probe.ts --cleanup-only`
  );

  const password = randomBytes(18).toString('base64url');
  const parameters = [
    { ParameterKey: 'Password', ParameterValue: password },
    { ParameterKey: 'InstanceId', ParameterValue: state.instanceId }
  ];
  const tags = [
    { Key: 'owner', Value: owner },
    { Key: 'purpose', Value: 'rds-template-class-probe' }
  ];
  const describeInstance = async () =>
    (
      await rds
        .send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: state.instanceId }))
        .catch((error: { name?: string }) => {
          if (error.name === 'DBInstanceNotFoundFault' || error.name === 'DBInstanceNotFound')
            return { DBInstances: [] };
          throw error;
        })
    ).DBInstances?.[0];
  /** Waits for one of `wanted`; with `after`, only a status of an update that started after it counts. */
  const waitForStack = async (wanted: string[], minutes: number, after?: Date) => {
    const until = Date.now() + minutes * MINUTE;
    for (;;) {
      const stack = await describeStack(cloudFormation, state.stackName);
      const status = stack?.StackStatus ?? 'DELETE_COMPLETE';
      const current = !after || (stack?.LastUpdatedTime && stack.LastUpdatedTime >= after);
      if (current) {
        if (wanted.includes(status)) return status;
        assert(status.endsWith('_IN_PROGRESS'), `The stack ended ${status}, not ${wanted.join(' or ')}.`);
      }
      assert(Date.now() < until, `Waited ${minutes} minutes for ${wanted.join(' or ')}; the stack is ${status}.`);
      await sleep(20_000);
    }
  };
  const waitForInstance = async (check: (status: string, size: string) => boolean, minutes: number) => {
    const until = Date.now() + minutes * MINUTE;
    for (;;) {
      const instance = await describeInstance();
      if (instance && check(instance.DBInstanceStatus ?? '', instance.DBInstanceClass ?? '')) return instance;
      assert(Date.now() < until, `Waited ${minutes} minutes for the instance.`);
      await sleep(20_000);
    }
  };
  /** RDS events of the instance since `since` that speak of its size. */
  const sizeEvents = async (since: Date) =>
    (
      (
        await rds.send(
          new DescribeEventsCommand({ SourceIdentifier: state.instanceId, SourceType: 'db-instance', StartTime: since })
        )
      ).Events ?? []
    )
      .map(({ Date: at, Message }) => `${at?.toISOString()} ${Message}`)
      .filter((line) => /class|instance type|size/i.test(line));
  /** Polls the instance while a stack update runs, and returns every status and size it saw. */
  const watchWhile = async (work: Promise<string>) => {
    const seen = new Set<string>();
    const finished = work.then(
      () => true,
      () => true
    );
    for (;;) {
      const instance = await describeInstance();
      seen.add(`${instance?.DBInstanceStatus} ${instance?.DBInstanceClass}`);
      if (await Promise.race([finished, sleep(10_000).then(() => false)])) break;
    }
    return { status: await work, seen: [...seen] };
  };
  const update = (body: string) =>
    cloudFormation.send(
      new UpdateStackCommand({ StackName: state.stackName, TemplateBody: body, Parameters: parameters, Tags: tags })
    );
  const markerName = `/${state.stackName}/marker`;

  const report: Record<string, unknown> = { run: state.run, region, startedAt: new Date().toISOString() };
  let failure: unknown;
  try {
    if (!cleanupOnly) {
      await cloudFormation.send(
        new CreateStackCommand({
          StackName: state.stackName,
          TemplateBody: template({ backupRetention: 1, marker: 'v1', markerName }),
          Parameters: parameters,
          Tags: tags
        })
      );
      await waitForStack(['CREATE_COMPLETE'], 40);
      await waitForInstance((status, size) => status === 'available' && size === TEMPLATE_CLASS, 20);

      // What `stacktape database resize` does: the size changes outside CloudFormation.
      await rds.send(
        new ModifyDBInstanceCommand({
          DBInstanceIdentifier: state.instanceId,
          DBInstanceClass: RUNNING_CLASS,
          ApplyImmediately: true
        })
      );
      await sleep(30_000);
      await waitForInstance((status, size) => status === 'available' && size === RUNNING_CLASS, 40);

      // `databaseUpdates`: how often CloudFormation must have updated the database, so each case tests what it says.
      const cases: { name: string; body: string; wanted: string; backupRetention: number; databaseUpdates: number }[] =
        [
          {
            name: 'A: nothing of the database changes',
            body: template({ backupRetention: 1, marker: 'v2', markerName }),
            wanted: 'UPDATE_COMPLETE',
            backupRetention: 1,
            databaseUpdates: 0
          },
          {
            name: 'B: another property of the database changes',
            body: template({ backupRetention: 2, marker: 'v3', markerName }),
            wanted: 'UPDATE_COMPLETE',
            backupRetention: 2,
            databaseUpdates: 1
          },
          {
            name: 'C: the update changes the database, fails later and rolls back',
            body: template({ backupRetention: 3, marker: 'v4', markerName, failAfterDatabase: true }),
            wanted: 'UPDATE_ROLLBACK_COMPLETE',
            backupRetention: 2,
            databaseUpdates: 2
          }
        ];
      const results: Record<string, unknown>[] = [];
      for (const probeCase of cases) {
        const since = new Date(Date.now() - 5_000);
        await update(probeCase.body);
        const { status, seen } = await watchWhile(waitForStack([probeCase.wanted], 40, since));
        const instance = await waitForInstance((instanceStatus) => instanceStatus === 'available', 20);
        const events = await sizeEvents(since);
        // Newest first: the database's events up to the start of this update, which is the stack's own event.
        const allEvents =
          (await cloudFormation.send(new DescribeStackEventsCommand({ StackName: state.stackName }))).StackEvents ?? [];
        const start = allEvents.findIndex(
          ({ LogicalResourceId, ResourceStatus, ResourceStatusReason }) =>
            LogicalResourceId === state.stackName &&
            ResourceStatus === 'UPDATE_IN_PROGRESS' &&
            ResourceStatusReason === 'User Initiated'
        );
        const stackEvents = allEvents
          .slice(0, start)
          .filter(({ LogicalResourceId }) => LogicalResourceId === 'Database')
          .map(
            ({ ResourceStatus, ResourceStatusReason }) =>
              `${ResourceStatus}${ResourceStatusReason ? ` ${ResourceStatusReason}` : ''}`
          );
        const result = {
          case: probeCase.name,
          stackStatus: status,
          sizeAfter: instance.DBInstanceClass,
          backupRetentionAfter: instance.BackupRetentionPeriod,
          statusesSeen: seen,
          rdsSizeEvents: events,
          databaseStackEvents: stackEvents
        };
        results.push(result);
        report.cases = results;
        console.info(JSON.stringify(result));
        assert(
          instance.DBInstanceClass === RUNNING_CLASS,
          `${probeCase.name}: the instance runs on ${instance.DBInstanceClass}.`
        );
        assert(events.length === 0, `${probeCase.name}: RDS shows a size change: ${events.join(' | ')}`);
        assert(
          stackEvents.filter((event) => event === 'UPDATE_COMPLETE').length === probeCase.databaseUpdates,
          `${probeCase.name}: CloudFormation updated the database ${stackEvents.filter((event) => event === 'UPDATE_COMPLETE').length} times, not ${probeCase.databaseUpdates}.`
        );
        assert(
          instance.BackupRetentionPeriod === probeCase.backupRetention,
          `${probeCase.name}: backup retention is ${instance.BackupRetentionPeriod}, not ${probeCase.backupRetention}.`
        );
      }
      report.passed = true;
    }
  } catch (error) {
    failure = error;
    report.passed = false;
    report.error = error instanceof Error ? error.message : String(error);
    console.error(`FAILED: ${report.error}`);
  } finally {
    // Cleanup: the stack and with it the instance, no final snapshot, no kept backups.
    const stack = await describeStack(cloudFormation, state.stackName);
    if (stack && stack.StackStatus !== 'DELETE_COMPLETE') {
      const ownerTag = stack.Tags?.find(({ Key }) => Key === 'owner')?.Value;
      assert(
        ownerTag === state.owner,
        `Stack ${state.stackName} is not this run's (owner ${ownerTag}); not deleting it.`
      );
      await cloudFormation.send(new DeleteStackCommand({ StackName: state.stackName }));
      await waitForStack(['DELETE_COMPLETE'], 40);
    }
    const leftInstance = await describeInstance().catch(() => undefined);
    const instanceGone = !leftInstance;
    const snapshotsLeft = async () =>
      (await rds.send(new DescribeDBSnapshotsCommand({ DBInstanceIdentifier: state.instanceId }))).DBSnapshots ?? [];
    // AWS removes the automated snapshots of a deleted instance itself, a few minutes after it is gone.
    let snapshots = await snapshotsLeft();
    if (instanceGone) {
      for (let wait = 0; wait < 20 && snapshots.length > 0; wait++) {
        await sleep(30_000);
        snapshots = await snapshotsLeft();
      }
    }
    const backups =
      (
        await rds
          .send(new DescribeDBInstanceAutomatedBackupsCommand({ DBInstanceIdentifier: state.instanceId }))
          .catch(() => ({ DBInstanceAutomatedBackups: [] }))
      ).DBInstanceAutomatedBackups ?? [];
    const cleanup = {
      stack: (await describeStack(cloudFormation, state.stackName)) ? 'present' : 'absent',
      instance: leftInstance ? (leftInstance.DBInstanceStatus ?? 'present') : 'absent',
      snapshots: snapshots.map(({ DBSnapshotIdentifier }) => DBSnapshotIdentifier),
      retainedBackups: backups.map(({ Status }) => Status)
    };
    const verified =
      cleanup.stack === 'absent' &&
      cleanup.instance === 'absent' &&
      !cleanup.snapshots.length &&
      !cleanup.retainedBackups.length;
    report.cleanup = { ...cleanup, verified };
    console.info(JSON.stringify(report, null, 2));
    await writeFile(`${stateFile}.report.json`, `${JSON.stringify(report, null, 2)}\n`);
    if (!verified) {
      console.error('Cleanup is not complete. Run the cleanup command printed at the start again.');
      process.exitCode = 1;
    }
  }
  if (failure) process.exit(1);
};

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
