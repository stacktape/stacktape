import { ALLOWED_MEMORY_VALUES_FOR_CPU, type FargateCpu } from '@stacktape/config/container-workload-resources';
import { coverageSince, functionLineId, lineCostUsd, maxOf, round, seriesOf } from '../cost-lines';
import type { CostEffect, Finding } from '../findings';
import { metricSubjects, products, type ContainerServiceFacts, type StageSnapshot } from '../snapshot';
import {
  MINIMUM_MONTHLY_SAVING_USD,
  investigation,
  isNonProduction,
  observedDays,
  percent,
  pricedChange,
  resourcePath,
  stageTypeReason,
  unpricedChange,
  usd,
  type CostRule,
  type RuleContext
} from './rule';

/** Peak CPU a resized task may reach, as a share of its new size. */
const CPU_HEADROOM = 0.7;
/** Peak memory a resized task may reach. Memory runs out abruptly, so it keeps more room than CPU. */
const MEMORY_HEADROOM = 0.75;
const MINIMUM_DAYS = 7;
const MINIMUM_COVERAGE = 0.8;

const FARGATE_SIZES = (Object.entries(ALLOWED_MEMORY_VALUES_FOR_CPU) as Array<[string, number[]]>)
  .flatMap(([cpu, memories]) => memories.map((memoryMiB) => ({ cpu: Number(cpu) as FargateCpu, memoryMiB })))
  .toSorted((a, b) => a.cpu - b.cpu || a.memoryMiB - b.memoryMiB);

const fargateServices = (snapshot: StageSnapshot) =>
  snapshot.containerServices.filter(
    (service): service is ContainerServiceFacts & { cpuVcpu: number; memoryMiB: number } =>
      service.capacity !== 'ec2' && service.cpuVcpu !== null && service.memoryMiB !== null
  );

const lineCost = ({ priced }: RuleContext, id: string) => {
  const line = priced.lines.find((candidate) => candidate.id === id);
  return line ? lineCostUsd(line) : 0;
};

export const oversizedFargateService: CostRule = {
  id: 'oversized-fargate-service',
  version: 1,
  kind: 'change',
  reads: 'hourly maximum CPU and memory utilization of the service (AWS/ECS)',
  minimumDays: MINIMUM_DAYS,
  minimumCoverage: MINIMUM_COVERAGE,
  exclusions: [
    'Services that scale or run more than one task: the service metric averages tasks and hides one task’s peak.',
    'Services whose size changed less than 7 days ago.',
    'Services on EC2 capacity.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    for (const service of fargateServices(snapshot)) {
      if (service.autoscaling || service.desiredCount !== 1) continue;
      const days = observedDays(snapshot, service.sizeSince);
      if (days < context.minimumDays) continue;
      const subject = metricSubjects.service(service.resourceName);
      const cpuSeries = seriesOf(snapshot, subject, 'cpuMaxPercent');
      const memorySeries = seriesOf(snapshot, subject, 'memoryMaxPercent');
      const coverage = Math.min(
        coverageSince(cpuSeries, service.sizeSince),
        coverageSince(memorySeries, service.sizeSince)
      );
      if (coverage < MINIMUM_COVERAGE) continue;
      const peakCpu = maxOf(cpuSeries, service.sizeSince);
      const peakMemory = maxOf(memorySeries, service.sizeSince);
      if (peakCpu === null || peakMemory === null) continue;

      const usedVcpu = (peakCpu / 100) * service.cpuVcpu;
      const usedMiB = (peakMemory / 100) * service.memoryMiB;
      const target = FARGATE_SIZES.find(
        (size) => size.cpu >= usedVcpu / CPU_HEADROOM && size.memoryMiB >= usedMiB / MEMORY_HEADROOM
      );
      if (!target) continue;
      if (target.cpu > service.cpuVcpu || target.memoryMiB > service.memoryMiB) continue;
      if (target.cpu === service.cpuVcpu && target.memoryMiB === service.memoryMiB) continue;

      const name = service.resourceName;
      const effects: CostEffect[] = [
        { kind: 'scale-quantity', lineId: `${name}:fargate-vcpu`, factor: target.cpu / service.cpuVcpu },
        { kind: 'scale-quantity', lineId: `${name}:fargate-memory`, factor: target.memoryMiB / service.memoryMiB }
      ];
      const finding = pricedChange({
        rule: oversizedFargateService,
        snapshot,
        context,
        resourceName: name,
        resourceType: service.resourceType,
        physicalResourceId: service.serviceArn,
        title: `Run ${name} on ${target.cpu} vCPU and ${target.memoryMiB / 1024} GB instead of ${service.cpuVcpu} vCPU and ${service.memoryMiB / 1024} GB.`,
        evidence: {
          windowDays: round(days, 1),
          coverage,
          facts: {
            cpuVcpu: service.cpuVcpu,
            memoryMiB: service.memoryMiB,
            peakCpuPercent: round(peakCpu, 1),
            peakMemoryPercent: round(peakMemory, 1),
            targetCpuVcpu: target.cpu,
            targetMemoryMiB: target.memoryMiB,
            tasks: 1
          },
          summary: `The one task of ${name} peaked at ${percent(peakCpu)} CPU and ${percent(peakMemory)} memory in ${Math.round(days)} days. On the smaller size the same peaks would be ${percent((usedVcpu / target.cpu) * 100)} CPU and ${percent((usedMiB / target.memoryMiB) * 100)} memory.`
        },
        risk: 'needs-approval',
        warnings: [
          'A traffic peak above anything seen in the window would slow the task down, or restart it when memory runs out.'
        ],
        edits: [
          {
            resourceName: name,
            path: resourcePath(name, 'resources', 'cpu'),
            expect: [{ state: 'present', value: service.cpuVcpu }],
            set: { state: 'present', value: target.cpu },
            stageScoped: true
          },
          {
            resourceName: name,
            path: resourcePath(name, 'resources', 'memory'),
            expect: [{ state: 'present', value: service.memoryMiB }],
            set: { state: 'present', value: target.memoryMiB },
            stageScoped: true
          }
        ],
        effects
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
  version: 1,
  kind: 'investigate',
  reads: 'hourly maximum CPU and memory utilization of the ECS cluster (AWS/ECS)',
  minimumDays: MINIMUM_DAYS,
  minimumCoverage: MINIMUM_COVERAGE,
  exclusions: ['Clusters whose peak CPU or memory reached 40%.'],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    for (const service of snapshot.containerServices) {
      if (service.capacity !== 'ec2' || !service.ec2) continue;
      if (observedDays(snapshot, service.createdAt) < context.minimumDays) continue;
      const subject = metricSubjects.ec2Cluster(service.resourceName);
      const cpuSeries = seriesOf(snapshot, subject, 'cpuMaxPercent');
      const memorySeries = seriesOf(snapshot, subject, 'memoryMaxPercent');
      const coverage = Math.min(
        coverageSince(cpuSeries, service.createdAt),
        coverageSince(memorySeries, service.createdAt)
      );
      if (coverage < MINIMUM_COVERAGE) continue;
      const peakCpu = maxOf(cpuSeries);
      const peakMemory = maxOf(memorySeries);
      if (peakCpu === null || peakMemory === null) continue;
      if (peakCpu >= EC2_PEAK_THRESHOLD_PERCENT || peakMemory >= EC2_PEAK_THRESHOLD_PERCENT) continue;
      const monthlyUsd = lineCost(context, `${service.resourceName}:ec2-instances`);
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
              instanceType: service.ec2.instanceTypes[0] ?? 'unknown',
              instances: service.ec2.instanceCount,
              peakClusterCpuPercent: round(peakCpu, 1),
              peakClusterMemoryPercent: round(peakMemory, 1),
              monthlyUsd: round(monthlyUsd, 2)
            },
            summary: `The cluster's instances peaked at ${percent(peakCpu)} CPU and ${percent(peakMemory)} memory in ${snapshot.windowDays} days. They cost ${usd(monthlyUsd)} a month.`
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
  version: 1,
  kind: 'change',
  reads: 'the service’s capacity, size and deployment type',
  minimumDays: 0,
  minimumCoverage: 0,
  exclusions: [
    'Stages that are not positively non-production.',
    'Services with gradual (CodeDeploy) deployments or on EC2 capacity, which Spot does not support yet.',
    'arm64 services.',
    'Services that cost less than $1 a month.'
  ],
  run: (context) => {
    const { snapshot } = context;
    if (!isNonProduction(snapshot)) return [];
    const findings: Finding[] = [];
    for (const service of fargateServices(snapshot)) {
      if (service.capacity !== 'fargate' || service.deploymentController !== 'ecs') continue;
      if (service.architecture !== 'x86_64') continue;
      const monthlyUsd =
        lineCost(context, `${service.resourceName}:fargate-vcpu`) +
        lineCost(context, `${service.resourceName}:fargate-memory`);
      if (monthlyUsd < MINIMUM_MONTHLY_SAVING_USD) continue;
      const name = service.resourceName;
      findings.push(
        unpricedChange({
          rule: nonProductionContainerOnDemand,
          snapshot,
          resourceName: name,
          resourceType: service.resourceType,
          physicalResourceId: service.serviceArn,
          title: `Run ${name} on Fargate Spot capacity.`,
          evidence: {
            windowDays: 0,
            coverage: 1,
            facts: {
              tasks: service.desiredCount,
              cpuVcpu: service.cpuVcpu,
              memoryMiB: service.memoryMiB,
              onDemandMonthlyUsd: round(monthlyUsd, 2)
            },
            summary: `${name} runs ${service.desiredCount} task${service.desiredCount === 1 ? '' : 's'} on regular Fargate capacity for ${usd(monthlyUsd)} a month. The stage is non-production: ${stageTypeReason(snapshot)}. Spot prices change with demand and are not in AWS's price list, so the saving is not estimated.`
          },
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
        })
      );
    }
    return findings;
  }
};

export const x86MayRunOnArm64: CostRule = {
  id: 'x86-may-run-on-arm64',
  version: 1,
  kind: 'investigate',
  reads: 'the architecture and cost of Fargate services and functions',
  minimumDays: 0,
  minimumCoverage: 0,
  exclusions: ['Resources where arm64 would save less than $1 a month.', 'Services on EC2 capacity.'],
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
          path: resourcePath(service.resourceName, 'resources', 'architecture'),
          what: 'its container images and their native dependencies build'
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
          path: resourcePath(fn.resourceName, 'architecture'),
          what: 'its dependencies with native code'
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
  path,
  what
}: {
  snapshot: StageSnapshot;
  resourceName: string;
  resourceType: string;
  physicalResourceId: string;
  nowUsd: number;
  armUsd: number;
  path: Array<string | number>;
  what: string;
}) =>
  investigation({
    rule: x86MayRunOnArm64,
    snapshot,
    resourceName,
    resourceType,
    physicalResourceId,
    title: `${resourceName} would cost ${usd(nowUsd - armUsd)} a month less on arm64, if ${what} run there.`,
    evidence: {
      windowDays: snapshot.windowDays,
      coverage: 1,
      facts: { x86MonthlyUsd: round(nowUsd, 2), arm64MonthlyUsd: round(armUsd, 2) },
      summary: `${resourceName} runs on x86 for ${usd(nowUsd)} a month; the same work on arm64 lists at ${usd(armUsd)}.`
    },
    risk: 'needs-approval',
    warnings: ['Whether the code runs on arm64 cannot be known from AWS. Test the change on a non-production stage.'],
    edits: [
      {
        resourceName,
        path,
        expect: [{ state: 'absent' }, { state: 'present', value: 'x86_64' }],
        set: { state: 'present', value: 'arm64' },
        stageScoped: false
      }
    ]
  });
