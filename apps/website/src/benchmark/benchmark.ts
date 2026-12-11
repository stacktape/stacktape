/**
 * The packaging benchmark as its page shows it. Every number comes from `src/data/packaging-benchmark.json`, which
 * `node bench/run.ts export-website` writes in https://github.com/stacktape/packaging-benchmark. Nothing here derives
 * a measurement: the helpers format values, size bars and sort each chart's rows from the fastest or smallest down.
 * SST is not in the charts: its numbers measure a different operation, and the repository publishes them with that
 * caveat.
 */
import data from '../data/packaging-benchmark.json';

const TOOL_NAMES: Record<string, string> = {
  stacktape: 'Stacktape',
  cdk: 'AWS CDK',
  serverless: 'Serverless Framework'
};

/** A value as a chart sets it: the figure, then its unit. */
type Amount = { figure: string; unit: string };
const seconds = (ms: number): Amount => ({ figure: (ms / 1000).toFixed(2), unit: 's' });
const size = (bytes: number): Amount =>
  bytes >= 1024 * 1024
    ? { figure: (bytes / 1024 / 1024).toFixed(1), unit: 'MB' }
    : { figure: (bytes / 1024).toFixed(1), unit: 'KB' };
const text = ({ figure, unit }: Amount) => `${figure} ${unit}`;

type Entry = {
  name: string;
  /** What stands quietly after the name: a container build's base image. */
  base?: string;
  amount: number;
  /** Stacktape's own row: the bright one, with the chart's one teal bar. */
  own: boolean;
  /** What stands quietly after the value. */
  note?: string;
};
type ChartRow = Omit<Entry, 'amount'> & Amount & { share: number };
export type BenchmarkChart = { title: string; rows: ChartRow[] };

/**
 * One chart: its rows from the lowest amount to the highest, each bar a share of `ceiling`. Charts that share a
 * ceiling share a scale, so a bar in one compares with a bar in the other.
 */
const chart = (
  title: string,
  entries: Entry[],
  format: (amount: number) => Amount,
  ceiling?: number
): BenchmarkChart => {
  const top = ceiling ?? Math.max(...entries.map((entry) => entry.amount));
  return {
    title,
    rows: entries
      .toSorted((a, b) => a.amount - b.amount)
      .map(({ name, base, own, note, amount }) => {
        const { figure, unit } = format(amount);
        return { name, base, own, note, figure, unit, share: amount / top };
      })
  };
};

/** The eight applications: three charts each, and the tools that have no result with the reason. */
export const APPLICATIONS = data.applications.map((app) => {
  const measured = app.tools.flatMap(({ tool, coldMs, oneEditMs, firstDeployBytes }) =>
    coldMs === null || oneEditMs === null || firstDeployBytes === null
      ? []
      : [{ name: TOOL_NAMES[tool] ?? tool, own: tool === 'stacktape', coldMs, oneEditMs, firstDeployBytes }]
  );
  const slowest = Math.max(...measured.flatMap(({ coldMs, oneEditMs }) => [coldMs, oneEditMs]));
  const by = (pick: (tool: (typeof measured)[number]) => number) =>
    measured.map((tool) => ({ name: tool.name, own: tool.own, amount: pick(tool) }));
  return {
    name: app.name,
    description: app.description,
    charts: [
      chart(
        'Cold package',
        by((tool) => tool.coldMs),
        seconds,
        slowest
      ),
      chart(
        'After a one-line change',
        by((tool) => tool.oneEditMs),
        seconds,
        slowest
      ),
      chart(
        'First-deploy upload',
        by((tool) => tool.firstDeployBytes),
        size
      )
    ],
    missing: app.tools.flatMap(({ tool, notMeasured }) =>
      notMeasured ? [{ name: TOOL_NAMES[tool] ?? tool, reason: notMeasured }] : []
    )
  };
});

const slowestBuild = Math.max(
  ...data.containers.flatMap((build) => [build.coldBuildMs, build.sourceEditRebuildMs, build.dependencyChangeRebuildMs])
);
const builds = (pick: (build: (typeof data.containers)[number]) => { amount: number; pushed?: number }) =>
  data.containers.map((build) => {
    const { amount, pushed } = pick(build);
    return {
      name: build.build,
      base: build.runtimeBase,
      own: build.build.startsWith('Stacktape'),
      amount,
      note: pushed === undefined ? undefined : `${text(size(pushed))} pushed`
    };
  });

/** The Express API as a container, built four ways. The three times share one scale. */
export const CONTAINER_CHARTS = [
  chart(
    'Compressed image size',
    builds((build) => ({ amount: build.imageCompressedBytes })),
    size
  ),
  chart(
    'Cold build',
    builds((build) => ({ amount: build.coldBuildMs })),
    seconds,
    slowestBuild
  ),
  chart(
    'Rebuild after a source edit',
    builds((build) => ({ amount: build.sourceEditRebuildMs, pushed: build.pushAfterSourceEditBytes })),
    seconds,
    slowestBuild
  ),
  chart(
    'Rebuild after a dependency change',
    builds((build) => ({ amount: build.dependencyChangeRebuildMs, pushed: build.pushAfterDependencyChangeBytes })),
    seconds,
    slowestBuild
  )
];

const growthTimes = data.appendix.rows.flatMap((row) => [row.stacktapeMs, row.cdkMs, row.serverlessMs]);
const slowestGrowth = Math.max(...growthTimes.filter((time) => time !== null));

/** The appendix: one generated API at five sizes, on one scale, so a tool's bar can be followed as the API grows. */
export const GROWTH = {
  description: data.appendix.description,
  charts: data.appendix.rows.map((row) =>
    chart(
      row.functions === 1 ? '1 function' : `${row.functions} functions`,
      [
        { tool: 'stacktape', time: row.stacktapeMs },
        { tool: 'cdk', time: row.cdkMs },
        { tool: 'serverless', time: row.serverlessMs }
      ].flatMap(({ tool, time }) =>
        time === null ? [] : [{ name: TOOL_NAMES[tool] ?? tool, own: tool === 'stacktape', amount: time }]
      ),
      seconds,
      slowestGrowth
    )
  )
};

const measuredOn = new Date(`${data.measuredOn}T00:00:00Z`).toLocaleDateString('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC'
});

/** When and on what the benchmark ran, and where its configurations and samples are. */
export const METHOD = {
  measuredOn,
  facts: [
    { name: 'Measured', value: measuredOn },
    { name: 'Times', value: `Median of ${data.samples} runs (1 for containers)` },
    { name: 'Machine', value: data.machine },
    { name: 'Stacktape', value: data.stacktapeVersion, detail: `commit ${data.stacktapeCommit.slice(0, 8)}` },
    {
      name: 'AWS CDK',
      value: data.toolVersions['aws-cdk'],
      detail: `aws-cdk-lib ${data.toolVersions['aws-cdk-lib']}`
    },
    { name: 'Serverless Framework', value: data.toolVersions.serverless }
  ],
  source: data.source,
  sstCaveat: data.sstCaveat
};
