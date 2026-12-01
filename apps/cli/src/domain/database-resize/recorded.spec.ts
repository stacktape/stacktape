/**
 * The decisions against what AWS really answered. Each file under `recorded/` holds the describe responses of one
 * moment of a real resize (from the database resize canary's `<variant>-aws.jsonl`, trimmed to the fields the steps
 * read, with the account and host names replaced), the plan and record of that moment, and the step that must follow.
 */
import type { BlueGreenDeployment, DBCluster, DBInstance } from '@aws-sdk/client-rds';
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideAurora } from './aurora';
import { observeAurora } from './aurora-observe';
import { decideRds, observeRds } from './blue-green';
import { checkResizeEligibility } from './eligibility';
import type { DatabaseResizeEntry, ResizeIo, ResizePlan, ResizeRdsApi } from './types';

type Recording = {
  /** The canary run, variant and time the responses come from. */
  source: string;
  /** The moment, in a sentence. */
  moment: string;
  plan: ResizePlan;
  entry?: DatabaseResizeEntry;
  now: string;
  aws: { cluster?: DBCluster; instances: DBInstance[]; blueGreen?: BlueGreenDeployment[] };
  /** The decision, or the part of it that matters. */
  expect: Record<string, unknown>;
  /** What the eligibility check must answer for this moment, when the moment is a database at rest. */
  eligibility?: Record<string, unknown>;
};

const DIRECTORY = join(import.meta.dirname, 'recorded');

const load = (file: string): Recording =>
  JSON.parse(readFileSync(join(DIRECTORY, file), 'utf8'), (key, value) =>
    typeof value === 'string' && /Time$/.test(key) && !Number.isNaN(Date.parse(value)) ? new Date(value) : value
  ) as Recording;

/** The recorded responses as the RDS API. A decision reads; any call that would change something fails the test. */
const recordedIo = ({ aws, entry, now, plan }: Recording): ResizeIo => {
  const refuse = async (): Promise<never> => {
    throw new Error('A decision must not change anything.');
  };
  const rds: ResizeRdsApi = {
    describeCluster: async (clusterId) => (aws.cluster?.DBClusterIdentifier === clusterId ? aws.cluster : undefined),
    listClusterInstances: async (clusterId) =>
      aws.instances.filter(({ DBClusterIdentifier }) => DBClusterIdentifier === clusterId),
    describeInstance: async (identifier) =>
      aws.instances.find(
        ({ DBInstanceIdentifier, DBInstanceArn }) => DBInstanceIdentifier === identifier || DBInstanceArn === identifier
      ),
    findInstanceByResourceId: async (dbiResourceId) =>
      aws.instances.find(({ DbiResourceId }) => DbiResourceId === dbiResourceId),
    findBlueGreenDeployments: async ({ name }) =>
      (aws.blueGreen ?? []).filter(({ BlueGreenDeploymentName }) => BlueGreenDeploymentName === name),
    listOrderableOptions: async ({ instanceClass }) => [
      { DBInstanceClass: instanceClass, StorageType: 'gp3', MultiAZCapable: true }
    ],
    findProxiesTargeting: async () => [],
    createInstance: refuse,
    modifyInstance: refuse,
    modifyCluster: refuse,
    failoverCluster: refuse,
    deleteInstance: refuse,
    addTags: refuse,
    createBlueGreenDeployment: refuse,
    switchoverBlueGreenDeployment: refuse,
    deleteBlueGreenDeployment: refuse,
    deleteRetainedBackups: refuse,
    hasRetainedBackups: async () => false,
    findInstancesTagged: async () => [],
    findRetainedBackupsTagged: async () => []
  };
  return {
    rds,
    record: {
      read: async () => (entry ? { version: 1, databases: { [plan.resourceName]: entry } } : undefined),
      write: refuse
    },
    now: () => Date.parse(now),
    confirmLock: refuse,
    sleep: refuse
  };
};

const files = readdirSync(DIRECTORY)
  .filter((file) => file.endsWith('.json'))
  .toSorted();

describe('the next step, decided from recorded AWS responses', () => {
  test('recordings exist for both paths', () => {
    expect(files.some((file) => file.startsWith('aurora-'))).toBe(true);
    expect(files.some((file) => file.startsWith('rds-'))).toBe(true);
  });

  test.each(files)('%s', async (file) => {
    const recording = load(file);
    const io = recordedIo(recording);
    const { plan, entry } = recording;
    const now = Date.parse(recording.now);
    const decision =
      plan.kind === 'aurora'
        ? decideAurora({ plan, observation: await observeAurora(plan, io), entry, now })
        : decideRds({ plan, observation: await observeRds(plan, entry, io), entry, now });
    expect({ moment: recording.moment, decision }).toMatchObject({
      moment: recording.moment,
      decision: recording.expect
    });
    if (recording.eligibility) {
      expect(await checkResizeEligibility({ plan, io })).toMatchObject(recording.eligibility);
    }
  });
});
