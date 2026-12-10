import { ALLOWED_MEMORY_VALUES_FOR_CPU, type FargateCpu } from '@stacktape/config/container-workload-resources';
import { coverageSince, functionLineId, lineCostUsd, maxOf, round, seriesOf } from '../cost-lines';
import type { Finding } from '../findings';
import { HOURS_PER_MONTH, metricSubjects, products, type ContainerServiceFacts, type StageSnapshot } from '../snapshot';
import {
  MINIMUM_MONTHLY_SAVING_USD,
  investigation,
  isNonProduction,
  observedDays,
  percent,
  pricedChange,
  resourcePath,
  nonProductionNote,
  unpricedChange,
  usd,
  type CostRule,
  type RuleContext
} from './rule';

/**
 * AWS's stated maximum discount of Fargate Spot over regular Fargate ("up to 70%"). AWS's price files list no Fargate
 * Spot rates (checked in the AmazonECS file on 3 Dec 2026), so this is the only ceiling there is.
 */
const FARGATE_SPOT_MAX_DISCOUNT_PERCENT = 70;

/** Peak CPU a smaller task may reach, as a share of its new size. */
const CPU_HEADROOM = 0.7;
const MINIMUM_DAYS = 7;
const MINIMUM_COVERAGE = 0.9;

const FARGATE_CPUS = Object.keys(ALLOWED_MEMORY_VALUES_FOR_CPU)
  .map((cpu) => Number(cpu) as FargateCpu)
  .toSorted((a, b) => a - b);

const fargateServices = (snapshot: StageSnapshot) =>
  snapshot.containerServices.filter(
    (service): service is ContainerServiceFacts & { cpuVcpu: number; memoryMiB: number } =>
      service.capacity !== 'ec2' && service.cpuVcpu !== null && service.memoryMiB !== null
  );

/** For a service the stage's own sleep stops: the hours its figures count. */
const sleepHours = ({ priced }: RuleContext, resourceName: string) => {
  const share = priced.lines.find((line) => line.id === `${resourceName}:fargate-vcpu`)?.sleepShare;
  return share
    ? ` The stage's sleep stops ${resourceName} outside its awake hours, so the figures count its tasks for about ${Math.round(HOURS_PER_MONTH * share)} hours a month.`
    : '';
};

const linesCost = ({ priced }: RuleContext, ids: string[]) => {
  const lines = ids.map((id) => priced.lines.find((candidate) => candidate.id === id));
  return lines.every((line) => line !== undefined) ? lines.reduce((sum, line) => sum + lineCostUsd(line!), 0) : null;
};

export const oversizedFargateService: CostRule = {
  id: 'oversized-fargate-service',
  label: 'oversized Fargate service',
  version: 4,
  kind: 'change',
  reads:
    'hourly maximum CPU utilization of the service (AWS/ECS), and its deployment history for when the size changed',
  minimumDays: MINIMUM_DAYS,
  minimumCoverage: MINIMUM_COVERAGE,
  prices:
    'A one-task service whose CPU, at its highest hour, would stay under 70% of a smaller CPU size that allows the same memory and still holds the CPU its containers reserve. Only CPU changes: a task with less CPU runs slower at a peak, it is not stopped.',
  investigates:
    'Never. Memory is not resized: ECS samples memory and records no highest point, so a short peak between samples could end a smaller task.',
  exclusions: [
    'Services that scale or run more than one task: the service metric averages tasks and hides one task’s peak.',
    'Services whose size changed, or whose deployment history could not be read, within the last 7 days.',
    'Services whose containers’ CPU reservations could not be read.',
    'Services on EC2 or Spot capacity.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    for (const service of fargateServices(snapshot)) {
      if (service.capacity !== 'fargate' || service.autoscaling || service.desiredCount !== 1) continue;
      if (!service.sizeSince || service.containerCpuUnits === null) continue;
      const reservedVcpu = service.containerCpuUnits / 1024;
      const days = observedDays(snapshot, service.sizeSince);
      if (days < context.minimumDays) {
        context.tooLittleHistory?.(days, service.resourceName);
        continue;
      }
      const cpuSeries = seriesOf(snapshot, metricSubjects.service(service.resourceName), 'cpuMaxPercent');
      const coverage = coverageSince(cpuSeries, 'cpuMaxPercent', service.sizeSince);
      if (coverage < MINIMUM_COVERAGE) continue;
      const peakCpu = maxOf(cpuSeries, service.sizeSince);
      if (peakCpu === null) continue;

      const usedVcpu = (peakCpu / 100) * service.cpuVcpu;
      const target = FARGATE_CPUS.find(
        (cpu) =>
          cpu < service.cpuVcpu &&
          cpu >= usedVcpu / CPU_HEADROOM &&
          cpu >= reservedVcpu &&
          ALLOWED_MEMORY_VALUES_FOR_CPU[cpu].includes(service.memoryMiB)
      );
      if (target === undefined) continue;

      const name = service.resourceName;
      const finding = pricedChange({
        rule: oversizedFargateService,
        snapshot,
        context,
        resourceName: name,
        resourceType: service.resourceType,
        physicalResourceId: service.serviceArn,
        title: `Run ${name} on ${target} vCPU instead of ${service.cpuVcpu}, with the same ${service.memoryMiB / 1024} GB of memory.`,
        evidence: {
          windowDays: round(days, 1),
          coverage,
          facts: {
            cpuVcpu: service.cpuVcpu,
            memoryMiB: service.memoryMiB,
            peakCpuPercent: round(peakCpu, 1),
            targetCpuVcpu: target,
            containerCpuUnits: service.containerCpuUnits,
            tasks: 1
          },
          summary: `In ${Math.round(days)} days at this size, the one task of ${name} used at most ${percent(peakCpu)} of its ${service.cpuVcpu} vCPU in any hour; on ${target} vCPU that peak would be ${percent((usedVcpu / target) * 100)}. Memory stays as it is: ECS samples memory and does not record its highest point.${sleepHours(context, name)}`
        },
        risk: 'needs-approval',
        warnings: ['A peak above anything seen in the window runs slower on less CPU.'],
        edits: [
          {
            resourceName: name,
            path: resourcePath(name, 'resources', 'cpu'),
            expect: [{ state: 'present', value: service.cpuVcpu }],
            set: { state: 'present', value: target },
            stageScoped: true
          }
        ],
        effects: [{ kind: 'scale-quantity', lineId: `${name}:fargate-vcpu`, factor: target / service.cpuVcpu }]
      });
      if (finding) findings.push(finding);
    }
    return findings;
  }
};

/** Cluster utilization below this, at its peak, suggests the instances may be larger than the work needs. */
const EC2_PEAK_THRESHOLD_PERCENT = 40;

export const oversizedEcsEc2Instance: CostRule = {
  id: 'oversized-ecs-ec2-instance',
  label: 'EC2 instances of a container workload that may be too large',
  version: 2,
  kind: 'investigate',
  reads: 'hourly maximum CPU and memory utilization of the ECS cluster (AWS/ECS)',
  minimumDays: MINIMUM_DAYS,
  minimumCoverage: MINIMUM_COVERAGE,
  prices: '',
  investigates:
    'Cluster CPU and memory stayed under 40% at their highest hour. How tasks are packed onto hosts cannot be read from these metrics.',
  exclusions: ['Clusters whose peak CPU or memory reached 40%.', 'Clusters younger than 7 days.'],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    for (const service of snapshot.containerServices) {
      if (service.capacity !== 'ec2' || !service.ec2?.instances.length) continue;
      const days = observedDays(snapshot, service.createdAt);
      if (days < context.minimumDays) {
        context.tooLittleHistory?.(days, service.resourceName);
        continue;
      }
      const subject = metricSubjects.ec2Cluster(service.resourceName);
      const cpuSeries = seriesOf(snapshot, subject, 'cpuMaxPercent');
      const memorySeries = seriesOf(snapshot, subject, 'memoryMaxPercent');
      const coverage = Math.min(
        coverageSince(cpuSeries, 'cpuMaxPercent', service.createdAt),
        coverageSince(memorySeries, 'memoryMaxPercent', service.createdAt)
      );
      if (coverage < MINIMUM_COVERAGE) continue;
      const peakCpu = maxOf(cpuSeries, service.createdAt);
      const peakMemory = maxOf(memorySeries, service.createdAt);
      if (peakCpu === null || peakMemory === null) continue;
      if (peakCpu >= EC2_PEAK_THRESHOLD_PERCENT || peakMemory >= EC2_PEAK_THRESHOLD_PERCENT) continue;
      const monthlyUsd = linesCost(
        context,
        service.ec2.instances.map(({ instanceType }) => `${service.resourceName}:ec2:${instanceType}`)
      );
      const hosts = service.ec2.instances.map(({ instanceType, count }) => `${count} × ${instanceType}`).join(', ');
      findings.push(
        investigation({
          rule: oversizedEcsEc2Instance,
          snapshot,
          resourceName: service.resourceName,
          resourceType: service.resourceType,
          physicalResourceId: service.serviceArn,
          title: `The EC2 instances of ${service.resourceName} may be larger than its containers need.`,
          evidence: {
            windowDays: snapshot.windowDays,
            coverage,
            facts: {
              instances: hosts,
              peakClusterCpuPercent: round(peakCpu, 1),
              peakClusterMemoryPercent: round(peakMemory, 1),
              ...(monthlyUsd !== null ? { monthlyUsd: round(monthlyUsd, 2) } : {})
            },
            summary: `The cluster's instances (${hosts}) peaked at ${percent(peakCpu)} CPU and ${percent(peakMemory)} memory in an hour.${monthlyUsd !== null ? ` They list at ${usd(monthlyUsd)} a month.` : ' Their price is not in the price list.'}`
          },
          risk: 'needs-approval',
          warnings: [
            'How containers are packed onto instances cannot be read from these metrics. Check the reserved CPU and memory of the tasks before choosing a smaller type.'
          ]
        })
      );
    }
    return findings;
  }
};

export const nonProductionContainerOnDemand: CostRule = {
  id: 'non-production-container-on-demand',
  label: 'non-production service not on Spot',
  version: 4,
  kind: 'change',
  reads: 'the service’s capacity, size, architecture and deployment type, and the stage type',
  minimumDays: 0,
  minimumCoverage: 0,
  prices:
    'Never with an estimate: AWS publishes no Fargate Spot prices, so the finding says only AWS’s stated maximum, up to about 70% less. The edit is offered for a rolling x86 Fargate service on a stage that is positively non-production.',
  investigates: 'Never.',
  exclusions: [
    'Stages that are not positively non-production, or whose stage type could not be read.',
    'Services with gradual (CodeDeploy) deployments or on EC2 capacity, which Spot does not support.',
    'arm64 services.',
    'Services whose regular capacity costs less than $1 a month.',
    'A CLI whose config does not accept `resources.useSpotInstances`.'
  ],
  run: (context) => {
    const { snapshot } = context;
    if (!isNonProduction(snapshot)) return [];
    const findings: Finding[] = [];
    for (const service of fargateServices(snapshot)) {
      if (service.capacity !== 'fargate' || service.deploymentController !== 'ecs') continue;
      if (service.architecture !== 'x86_64') continue;
      const name = service.resourceName;
      const monthlyUsd = linesCost(context, [`${name}:fargate-vcpu`, `${name}:fargate-memory`]);
      if (monthlyUsd === null || monthlyUsd < MINIMUM_MONTHLY_SAVING_USD) continue;
      const tasks = service.autoscaling ? `at least ${service.minCount}` : String(service.desiredCount);
      const finding = unpricedChange({
        rule: nonProductionContainerOnDemand,
        snapshot,
        context,
        resourceName: name,
        resourceType: service.resourceType,
        physicalResourceId: service.serviceArn,
        title: `Run ${name} on Fargate Spot capacity.`,
        evidence: {
          windowDays: 0,
          coverage: 1,
          facts: {
            tasks,
            cpuVcpu: service.cpuVcpu,
            memoryMiB: service.memoryMiB,
            onDemandMonthlyUsd: round(monthlyUsd, 2)
          },
          summary: `${name} runs ${tasks} task${tasks === '1' ? '' : 's'} on regular Fargate capacity, listed at ${usd(monthlyUsd)} a month.${sleepHours(context, name)} ${nonProductionNote(snapshot)} Spot prices change with demand and are not in AWS's price list, so the saving is not estimated.`
        },
        savingUpTo: { basis: 'aws-stated-maximum', percent: FARGATE_SPOT_MAX_DISCOUNT_PERCENT },
        risk: 'non-production',
        warnings: [
          'AWS can stop a Spot task with two minutes’ notice. ECS starts a replacement, which can take a minute.',
          'When AWS has no Spot capacity in the region, new tasks wait until it has.'
        ],
        edits: [
          {
            resourceName: name,
            path: resourcePath(name, 'resources', 'useSpotInstances'),
            expect: [{ state: 'absent' }, { state: 'present', value: false }],
            set: { state: 'present', value: true },
            stageScoped: true
          }
        ]
      });
      if (finding) findings.push(finding);
    }
    return findings;
  }
};

export const x86MayRunOnArm64: CostRule = {
  id: 'x86-may-run-on-arm64',
  label: 'x86 that may run on arm64',
  version: 4,
  kind: 'investigate',
  reads: 'the architecture and cost of Fargate services and functions',
  minimumDays: 0,
  minimumCoverage: 0,
  prices: '',
  investigates:
    'The same capacity on arm64 lists at least $1 a month lower; the finding states that difference as the most it can save. Whether the code and its dependencies run on arm64 cannot be known from AWS.',
  exclusions: ['Resources where arm64 would list less than $1 a month lower.', 'Services on EC2 or Spot capacity.'],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    const armPrice = (productName: string) => snapshot.prices[productName]?.unitPriceUsd;

    for (const service of fargateServices(snapshot)) {
      if (service.architecture !== 'x86_64' || service.capacity !== 'fargate') continue;
      const cpuArm = armPrice(products.fargateCpu('arm64'));
      const memoryArm = armPrice(products.fargateMemory('arm64'));
      const cpuLine = context.priced.lines.find((line) => line.id === `${service.resourceName}:fargate-vcpu`);
      const memoryLine = context.priced.lines.find((line) => line.id === `${service.resourceName}:fargate-memory`);
      if (cpuArm === undefined || memoryArm === undefined || !cpuLine || !memoryLine) continue;
      const nowUsd = lineCostUsd(cpuLine) + lineCostUsd(memoryLine);
      const armUsd = cpuLine.quantityPerMonth * cpuArm + memoryLine.quantityPerMonth * memoryArm;
      if (nowUsd - armUsd < MINIMUM_MONTHLY_SAVING_USD) continue;
      findings.push(
        armInvestigation({
          snapshot,
          resourceName: service.resourceName,
          resourceType: service.resourceType,
          physicalResourceId: service.serviceArn,
          nowUsd,
          armUsd,
          what: 'its container images build and run there',
          sleep: sleepHours(context, service.resourceName)
        })
      );
    }

    for (const fn of snapshot.functions) {
      if (fn.architecture !== 'x86_64') continue;
      const line = context.priced.lines.find((candidate) => candidate.id === functionLineId(fn.resourceName));
      const armRate = armPrice(products.lambdaCompute('arm64'));
      if (!line || armRate === undefined) continue;
      const nowUsd = lineCostUsd(line);
      const armUsd = line.quantityPerMonth * armRate;
      if (nowUsd - armUsd < MINIMUM_MONTHLY_SAVING_USD) continue;
      findings.push(
        armInvestigation({
          snapshot,
          resourceName: fn.resourceName,
          resourceType: fn.resourceType,
          physicalResourceId: fn.functionName,
          nowUsd,
          armUsd,
          what: 'its dependencies with native code run there'
        })
      );
    }
    return findings;
  }
};

const armInvestigation = ({
  snapshot,
  resourceName,
  resourceType,
  physicalResourceId,
  nowUsd,
  armUsd,
  what,
  sleep = ''
}: {
  snapshot: StageSnapshot;
  resourceName: string;
  resourceType: string;
  physicalResourceId: string;
  nowUsd: number;
  armUsd: number;
  what: string;
  sleep?: string;
}) =>
  investigation({
    rule: x86MayRunOnArm64,
    snapshot,
    resourceName,
    resourceType,
    physicalResourceId,
    title: `${resourceName} could cost less on arm64, if ${what}.`,
    evidence: {
      windowDays: snapshot.windowDays,
      coverage: 1,
      facts: { x86MonthlyUsd: round(nowUsd, 2), arm64MonthlyUsd: round(armUsd, 2) },
      summary: `${resourceName} runs on x86 at ${usd(nowUsd)} a month; the same capacity on arm64 lists at ${usd(armUsd)}.${sleep}`
    },
    risk: 'needs-approval',
    warnings: ['Whether the code runs on arm64 cannot be known from AWS. Try it on a non-production stage first.'],
    // Checked arithmetic on list prices: only whether the code runs there is unknown.
    savingUpTo: { basis: 'list-price', monthlyUsd: round(nowUsd - armUsd, 2) }
  });
