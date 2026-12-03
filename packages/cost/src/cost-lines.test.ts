import { describe, expect, test } from 'bun:test';
import type { StacktapeConfig } from '@stacktape/config';
import { ROOT_VOLUME_GB } from '@stacktape/config/instance-footprint';
import { PRICES, allOptions, series, service, snapshot, withMetric } from './__fixtures__/snapshot';
import { lineCostUsd, stageCostLines } from './cost-lines';
import type { ChangeFinding, CostLine } from './findings';
import { runCostRules } from './rules';
import { metricSubjects, type StageSnapshot } from './snapshot';
import { sleepAwakeShare } from './sleep-plan';
import { sizeWhatSleepStopped } from './stage-scan';

const HOURS_PER_MONTH = 720;
/**
 * Weekdays 08:00 to 19:00 for a stage without a database: 11 hours, the wake that starts 8 minutes before 08:00 and the
 * 2 minutes it takes to go to sleep, five days a week.
 */
const OFFICE_HOURS = { timezone: 'Europe/Prague', from: '08:00', to: '19:00' };
const OFFICE_SHARE = (5 * (11 + 10 / 60)) / 168;

/** One task of 1 vCPU and 2 GB with a public address and a Cloud Map registration, quiet at 10% CPU. */
const api = (overrides: Parameters<typeof service>[0] = {}) =>
  service({ publicIp: true, serviceDiscovery: 'cloud-map', ...overrides });
const quietCpu = withMetric({}, metricSubjects.service('api'), 'cpuMaxPercent', series(10));

const stage = (sleep: StageSnapshot['existingSleep'] | 'none', overrides: Partial<StageSnapshot> = {}) =>
  snapshot({
    containerServices: [api()],
    metrics: quietCpu,
    connections: { connectTo: { api: [] }, keepAwake: [] },
    ...(sleep === 'none' ? {} : { sleepConfigured: true, ...(sleep ? { existingSleep: sleep } : {}) }),
    ...overrides
  });
const officeHours = { awakeShare: OFFICE_SHARE, whenIdle: false };

const quantities = (snap: StageSnapshot) =>
  Object.fromEntries(stageCostLines(snap).lines.map((line) => [line.id, line.quantityPerMonth]));
const lineOf = (snap: StageSnapshot, id: string) => stageCostLines(snap).lines.find((line) => line.id === id);
const resize = (snap: StageSnapshot) =>
  runCostRules(snap, allOptions).find((finding) => finding.ruleId === 'oversized-fargate-service') as
    | ChangeFinding
    | undefined;

/** The resize from 1 to 0.25 vCPU saves three quarters of the vCPU line. */
const FULL_RESIZE_SAVING = HOURS_PER_MONTH * PRICES['ECS-cpu-AMD64-Linux']!.unitPriceUsd * 0.75;

describe("a Fargate service under the stage's own sleep", () => {
  test('weekday office hours: tasks, their addresses and registrations are priced for the awake hours', () => {
    const snap = stage(officeHours);
    expect(quantities(snap)).toMatchObject({
      'api:fargate-vcpu': expect.closeTo(HOURS_PER_MONTH * OFFICE_SHARE, 6),
      'api:fargate-memory': expect.closeTo(2 * HOURS_PER_MONTH * OFFICE_SHARE, 6),
      'api:public-ip': expect.closeTo(HOURS_PER_MONTH * OFFICE_SHARE, 6),
      'api:cloud-map': expect.closeTo(OFFICE_SHARE, 6),
      // The namespace's hosted zone bills all month.
      'service-discovery:hosted-zone': 1
    });
    const vcpu = lineOf(snap, 'api:fargate-vcpu')!;
    expect(vcpu.sleepShare).toBeCloseTo(OFFICE_SHARE, 6);
    expect(vcpu.label).toBe("vCPU of api (1 × 1 vCPU), running about 239 hours a month under the stage's sleep");
  });

  test('weekday office hours: a resize saves only for the awake hours, and says so', () => {
    const finding = resize(stage(officeHours));
    expect(finding?.monthlySavingUsd).toBeCloseTo(FULL_RESIZE_SAVING * OFFICE_SHARE, 2);
    expect(finding?.evidence.summary).toContain('figures count its tasks for about 239 hours a month');
  });

  test('scanned while asleep: the deployed task count is priced, not the 0 AWS shows', () => {
    const config = {
      serviceName: 'shop',
      resources: { api: { type: 'web-service', properties: { scaling: { minInstances: 1, maxInstances: 1 } } } },
      stackConfig: { sleep: { awakeHours: OFFICE_HOURS } }
    } as unknown as StacktapeConfig;
    const asleep = stage(officeHours, { containerServices: [api({ desiredCount: 0 })] });
    sizeWhatSleepStopped(asleep, config);
    expect(asleep.asleepAtScan).toEqual(['api']);
    expect(asleep.containerServices[0]!.desiredCount).toBe(1);
    expect(stageCostLines(asleep)).toEqual(stageCostLines(stage(officeHours)));
    expect(resize(asleep)?.monthlySavingUsd).toBeCloseTo(FULL_RESIZE_SAVING * OFFICE_SHARE, 2);
  });

  test('scanned while asleep without `scaling`: one task, as the deploy runs it', () => {
    const config = {
      serviceName: 'shop',
      resources: { api: { type: 'web-service', properties: {} } },
      stackConfig: { sleep: { awakeHours: OFFICE_HOURS } }
    } as unknown as StacktapeConfig;
    const asleep = stage(officeHours, { containerServices: [api({ desiredCount: 0 })] });
    sizeWhatSleepStopped(asleep, config);
    expect(asleep.containerServices[0]!.desiredCount).toBe(1);
  });

  test('a service the sleep keeps running, and one at 0 tasks that the sleep does not stop, stay as read', () => {
    const config = {
      serviceName: 'shop',
      resources: { api: { type: 'web-service', properties: { scaling: { minInstances: 2, maxInstances: 2 } } } },
      stackConfig: { sleep: { awakeHours: OFFICE_HOURS, keepAwake: ['api'] } }
    } as unknown as StacktapeConfig;
    const kept = stage(officeHours, {
      containerServices: [api({ desiredCount: 0 })],
      connections: { connectTo: { api: [] }, keepAwake: ['api'] }
    });
    sizeWhatSleepStopped(kept, config);
    expect(kept.asleepAtScan).toBeUndefined();
    expect(kept.containerServices[0]!.desiredCount).toBe(0);
    const awake = stage(officeHours, { connections: { connectTo: { api: [] }, keepAwake: ['api'] } });
    expect(quantities(awake)['api:fargate-vcpu']).toBe(HOURS_PER_MONTH);
    expect(lineOf(awake, 'api:fargate-vcpu')!.sleepShare).toBeUndefined();
  });

  test('awake hours with `whenIdle`: the floor, with `afterMinutes` after each awake period', () => {
    const share = sleepAwakeShare(
      { awakeHours: OFFICE_HOURS, whenIdle: { afterMinutes: 30 } },
      { stopsDatabase: true }
    )!;
    expect(share).toBeCloseTo((5 * (11.5 + 19 / 60)) / 168, 6);
    const snap = stage({ awakeShare: share, whenIdle: true });
    expect(quantities(snap)['api:fargate-vcpu']).toBeCloseTo(HOURS_PER_MONTH * share, 6);
    expect(resize(snap)?.monthlySavingUsd).toBeCloseTo(FULL_RESIZE_SAVING * share, 2);
  });

  test('`whenIdle` only: how long it sleeps is unknown, so the whole month is priced', () => {
    expect(sleepAwakeShare({ whenIdle: true }, { stopsDatabase: true })).toBeNull();
    const snap = stage({ awakeShare: null, whenIdle: true });
    expect(quantities(snap)['api:fargate-vcpu']).toBe(HOURS_PER_MONTH);
    expect(lineOf(snap, 'api:fargate-vcpu')!.sleepShare).toBeUndefined();
    expect(resize(snap)?.monthlySavingUsd).toBeCloseTo(FULL_RESIZE_SAVING, 2);
  });

  test('a stage without sleep is priced as before', () => {
    const snap = stage('none');
    expect(quantities(snap)).toMatchObject({
      'api:fargate-vcpu': HOURS_PER_MONTH,
      'api:fargate-memory': 2 * HOURS_PER_MONTH,
      'api:public-ip': HOURS_PER_MONTH,
      'api:cloud-map': 1
    });
    expect(stageCostLines(snap).lines.some((line) => line.sleepShare !== undefined)).toBe(false);
    expect(lineOf(snap, 'api:fargate-vcpu')!.label).toBe('vCPU of api (1 × 1 vCPU)');
    const finding = resize(snap);
    expect(finding?.monthlySavingUsd).toBeCloseTo(FULL_RESIZE_SAVING, 2);
    expect(finding?.evidence.summary).not.toContain('sleep');
  });
});

describe("bastions and NAT instances under the stage's own sleep", () => {
  const withBastionAndNat = (overrides: Partial<StageSnapshot> = {}) =>
    stage(officeHours, {
      containerServices: [],
      metrics: {},
      bastions: [{ resourceName: 'jump', instanceTypes: ['t3.micro'] }],
      natInstances: [{ instanceType: 't4g.nano' }],
      connections: { connectTo: { jump: [] }, keepAwake: [] },
      ...overrides
    });

  test('the instances and their volumes are priced for the awake hours; the NAT Elastic IP bills all month', () => {
    expect(quantities(withBastionAndNat())).toMatchObject({
      'jump:bastion:0': expect.closeTo(HOURS_PER_MONTH * OFFICE_SHARE, 6),
      'jump:bastion:0:public-ip': expect.closeTo(HOURS_PER_MONTH * OFFICE_SHARE, 6),
      'jump:bastion:0:root-volume': expect.closeTo(ROOT_VOLUME_GB * OFFICE_SHARE, 6),
      'nat-instance:0': expect.closeTo(HOURS_PER_MONTH * OFFICE_SHARE, 6),
      'nat-instance:0:root-volume': expect.closeTo(ROOT_VOLUME_GB * OFFICE_SHARE, 6),
      'nat-instance:0:public-ip': HOURS_PER_MONTH
    });
  });

  test('scanned while asleep: the instance types come from the deployed config', () => {
    const config = {
      serviceName: 'shop',
      resources: { jump: { type: 'bastion', properties: {} } },
      stackConfig: { nat: { type: 'ec2' }, sleep: { awakeHours: OFFICE_HOURS } }
    } as unknown as StacktapeConfig;
    const asleep = withBastionAndNat({
      bastions: [{ resourceName: 'jump', instanceTypes: [] }],
      natInstances: [],
      emptyNatInstanceGroups: 1
    });
    sizeWhatSleepStopped(asleep, config);
    expect(asleep.asleepAtScan).toEqual(['NAT instance', 'jump']);
    expect(asleep.bastions).toEqual([{ resourceName: 'jump', instanceTypes: ['t3.micro'] }]);
    expect(asleep.natInstances).toEqual([{ instanceType: 't4g.nano' }]);
    expect(quantities(asleep)).toEqual(quantities(withBastionAndNat()));
  });

  test('something kept awake keeps the NAT instances running all month, and an empty group stays empty', () => {
    const keptAwake = { connectTo: { jump: [] }, keepAwake: ['jump'] };
    const snap = withBastionAndNat({ connections: keptAwake });
    expect(quantities(snap)).toMatchObject({
      'jump:bastion:0': HOURS_PER_MONTH,
      'nat-instance:0': HOURS_PER_MONTH,
      'nat-instance:0:root-volume': ROOT_VOLUME_GB
    });
    const config = {
      serviceName: 'shop',
      resources: { jump: { type: 'bastion', properties: {} } },
      stackConfig: { nat: { type: 'ec2' }, sleep: { awakeHours: OFFICE_HOURS, keepAwake: ['jump'] } }
    } as unknown as StacktapeConfig;
    const empty = withBastionAndNat({ connections: keptAwake, natInstances: [], emptyNatInstanceGroups: 1 });
    sizeWhatSleepStopped(empty, config);
    expect(empty.natInstances).toEqual([]);
    expect(empty.asleepAtScan).toBeUndefined();
  });
});

const total = (lines: CostLine[]) => lines.reduce((sum, line) => sum + lineCostUsd(line), 0);

test('the line totals of a sleeping stage add up to the awake share of the stopping lines', () => {
  const awake = stageCostLines(stage('none')).lines;
  const asleep = stageCostLines(stage(officeHours)).lines;
  const zone = PRICES['Route53-hosted-zone']!.unitPriceUsd;
  expect(total(asleep) - zone).toBeCloseTo((total(awake) - zone) * OFFICE_SHARE, 6);
});
