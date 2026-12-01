import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import stripAnsi from 'strip-ansi';
import type { StackPricingEstimate } from '@stacktape/pricing/estimator';
import { summarizeEstimate } from '@stacktape/pricing/summary';
import { getResourceCostLabel, getStackCostLabel } from '../commands/init/utils/output-formatting';
import { estimateConfigYaml, estimateMonthlyCost, formatMonthlyDelta } from './pricing';

const priced = (estimate: StackPricingEstimate) => async () => ({
  estimate,
  summary: summarizeEstimate({ estimate, region: 'eu-west-1', pricesAsOf: '2026-12-01T00:00:00.000Z' })
});
const flat = (pricePerMonth: number, extra: object = {}) => ({
  name: 'p',
  description: 'p',
  priceModel: 'flat',
  pricePerMonth,
  ...extra
});
const resource = (costBreakdown: object[], extra: object = {}) => ({
  priceInfo: { totalMonthlyFlat: 0, incomplete: false, costBreakdown },
  ...extra
});
const estimateOf = (resourcesBreakdown: Record<string, unknown>, unpricedReasons: Record<string, string> = {}) =>
  ({
    flatMonthlyCost: 0,
    incomplete: false,
    unpricedResources: Object.keys(unpricedReasons),
    unpricedReasons,
    resourcesBreakdown
  }) as StackPricingEstimate;

describe('init shows the same four-part estimate as deploy (review P1-7)', () => {
  test('another company’s charge is named, never added to the AWS amount', async () => {
    const estimate = estimateOf({
      api: resource([flat(3.6)]),
      mongo: resource([], { thirdParty: [{ vendor: 'MongoDB Atlas', description: 'cluster tier M10' }] })
    });
    expect(await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(estimate))).toEqual({
      monthly: '$3.60/mo + MongoDB Atlas charges',
      byResource: { api: '$3.60/mo', mongo: 'billed by MongoDB Atlas' },
      region: 'eu-west-1',
      flatMonthly: 3.6
    });
    const { summary } = await priced(estimate)();
    expect(stripAnsi(getStackCostLabel(summary))).toBe('~$3.60/mo + MongoDB Atlas charges');
    expect(stripAnsi(getResourceCostLabel(summary, 'mongo'))).toBe('billed by MongoDB Atlas');
  });

  test('a charge that always bills but is not priced makes the amount a lower bound, and the resource is named', async () => {
    const estimate = estimateOf(
      { api: resource([flat(20)], { notPriced: [{ description: 'Cloud Map service discovery', fixed: true }] }) },
      { construct: 'Stacktape cannot see which resources the construct creates.' }
    );
    const price = await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(estimate));
    expect(price?.monthly).toBe('$20/mo or more');
    expect(price?.byResource).toEqual({ api: '$20/mo', construct: 'Price unavailable' });
    expect(price?.unpricedFixed).toEqual([
      'api: Cloud Map service discovery',
      'construct: Stacktape cannot see which resources the construct creates.'
    ]);
  });

  test('scaling from zero shows the maximum; usage-only resources say pay-per-use', async () => {
    const estimate = estimateOf({
      workers: resource([flat(0, { pricePerMonthUpper: 80 })]),
      fn: resource([
        { name: 'l', description: 'Lambda compute', priceModel: 'pay-per-use', pricePerUnit: 0.0000166667 }
      ])
    });
    const price = await estimateMonthlyCost('resources: {}', 'eu-west-1', priced(estimate));
    expect(price?.monthly).toBe('$0/mo + pay-per-use costs');
    expect(price?.byResource).toEqual({ workers: '$0/mo (up to $80/mo)', fn: 'pay-per-use' });
    const { summary } = await priced(estimate)();
    expect(stripAnsi(getResourceCostLabel(summary, 'workers'))).toBe('~$0/mo (up to $80/mo)');
    expect(stripAnsi(getResourceCostLabel(summary, 'other'))).toBe('-');
  });

  test('a stalled price server holds neither terminal init path for more than about 1.5 s (re-check)', async () => {
    // A server that accepts the request and never answers.
    const stalled = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Promise<Response>(() => undefined) });
    const home = await mkdtemp(join(tmpdir(), 'stacktape-init-price-'));
    const probe = join(home, 'probe.ts');
    // `run-init` prices with `estimateMonthlyCost`, the starter-project path with `estimateConfigYaml`.
    await writeFile(
      probe,
      `const pricing = await import(${JSON.stringify(join(import.meta.dir, 'pricing.ts'))});
const yaml = 'resources:\\n  api:\\n    type: function\\n    properties:\\n      packaging:\\n        type: stacktape-lambda-buildpack\\n';
const timed = async (work) => { const started = performance.now(); const value = await work(); return { ms: performance.now() - started, priced: value !== undefined }; };
console.log(JSON.stringify([await timed(() => pricing.estimateMonthlyCost(yaml, 'eu-west-1')), await timed(() => pricing.estimateConfigYaml(yaml, 'eu-west-1'))]));
process.exit(0);
`
    );
    try {
      const child = Bun.spawn([process.execPath, probe], {
        cwd: join(import.meta.dir, '..', '..'),
        env: {
          ...process.env,
          HOME: home,
          STACKTAPE_PRICE_SNAPSHOT_URL: `http://127.0.0.1:${stalled.port}/v1/aws-prices.json.gz`
        },
        stdout: 'pipe',
        stderr: 'pipe'
      });
      const [stdout, stderr] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
      ]);
      await child.exited;
      const [runInit, starter] = JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null') as {
        ms: number;
        priced: boolean;
      }[];
      expect({ stderr: stderr.slice(-500), runInit: runInit.priced, starter: starter.priced }).toEqual({
        stderr: stderr.slice(-500),
        runInit: true,
        starter: true
      });
      expect(runInit.ms).toBeLessThan(1500);
      // The second call reuses the same prices.
      expect(starter.ms).toBeLessThan(1500);
    } finally {
      stalled.stop(true);
      await rm(home, { recursive: true, force: true });
    }
  }, 20_000);

  test('a configuration that cannot be read has no price rather than an error', async () => {
    expect(await estimateMonthlyCost('resources: [unclosed', 'eu-west-1')).toBeUndefined();
    expect(await estimateConfigYaml('just a string')).toBeUndefined();
    expect(await estimateConfigYaml('- a list')).toBeUndefined();
  });

  test('a choice shows what it adds or saves, and rounding noise reads as the same price', () => {
    expect([15.33, -3.8, 0.2, -0.4, 120.6].map(formatMonthlyDelta)).toEqual([
      '+$15/mo',
      '-$3.80/mo',
      'Same price',
      'Same price',
      '+$121/mo'
    ]);
  });
});
