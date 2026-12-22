import { describe, expect, it } from 'bun:test';
import type { WizardState } from '../session';
import {
  billOrder,
  breakdownAmounts,
  costLineLabel,
  costLinesOf,
  estimateOf,
  exactMoney,
  money,
  monthlyDelta,
  monthlyTotal,
  optionPrice,
  perMillionRequests,
  requestCount,
  resourcePrice,
  roughly,
  secretNamesIn,
  secretsDetail,
  trafficExamples,
  usageRate
} from './review-costs';
import { awsServiceOf, resourceFacts, sizeSummary } from './review-model';

type Price = NonNullable<NonNullable<WizardState['composition']>['price']>;

/** The estimate the CLI sends for a Next.js site and a Postgres database, close to the real estimator's shape. */
const price: Price = {
  monthly: '$32/mo + pay-per-use costs',
  byResource: { mainDatabase: '$32/mo', app: 'pay-per-use' },
  region: 'eu-west-1',
  flatMonthly: 32.5,
  resourceFlat: { mainDatabase: 32.5, app: 0 },
  lines: {
    mainDatabase: [
      { name: 'EC2-public-ip', priceModel: 'flat', monthly: 4.02, rate: 0.005, unit: 'Hrs' },
      { name: 'RDS-gp2-storage-postgres', priceModel: 'flat', monthly: 2.53, rate: 0.115, unit: 'GB-Mo', quantity: 20 },
      { name: 'RDS-instance-db.t4g.small-postgres', priceModel: 'flat', monthly: 25.95, rate: 0.032, unit: 'Hrs' }
    ],
    app: [
      { name: 'S3-storage', priceModel: 'pay-per-use', rate: 0.023, unit: 'GB-Mo' },
      { name: 'CloudFront-price-per-10000-req', priceModel: 'pay-per-use', rate: 0.01, unit: '10K requests' },
      { name: 'Lambda-execution-time', priceModel: 'pay-per-use', rate: 0.0000166667, unit: 'Lambda-GB-Second' },
      { name: 'Lambda-price-per-request', priceModel: 'pay-per-use', rate: 0.2, unit: '1M requests' }
    ]
  },
  settings: {
    mainDatabase: {
      instanceSize: {
        'db.t4g.micro': { resource: 19.3, total: 19.3 },
        'db.t4g.small': { resource: 32.5, total: 32.5 }
      },
      multiAz: { false: { resource: 32.5, total: 32.5 }, true: { resource: 60.98, total: 60.98 } },
      access: { public: { resource: 32.5, total: 32.5 }, private: { resource: 28.48, total: 40.85 } }
    }
  }
};

type Composition = NonNullable<WizardState['composition']>;

/** A reviewed project whose composition is `composition`. */
const stateOf = (composition: Partial<Composition>): WizardState => ({
  phase: 'reviewing',
  projectName: 'shop',
  timeline: [],
  answers: {},
  composition: { resources: {}, provenance: {}, gaps: [], unsetSettings: [], deployable: true, ...composition }
});

describe('the money on the Review step', () => {
  it('is one format everywhere: whole dollars from a dollar up, cents only below', () => {
    expect([1204.4, 32.5, 9.91, 4, 0.4, 0].map(money)).toEqual(['$1,204', '$33', '$10', '$4', '$0.40', '$0']);
    expect(exactMoney(1.867)).toBe('$1.87');
    expect(monthlyDelta(28.48)).toBe('+$28/mo');
    expect(monthlyDelta(-4.02)).toBe('−$4/mo');
    expect(monthlyDelta(0.3)).toBeUndefined();
  });

  it('adds up: the total is the rows as they are shown, and a breakdown is its row', () => {
    const two: Price = { ...price, flatMonthly: 38.74, resourceFlat: { mainDatabase: 32.5, app: 0, bastion: 6.24 } };
    // $33 + $6, not $39 from the unrounded sum.
    expect(monthlyTotal(two)).toBe(39);
    expect(monthlyTotal({ ...two, resourceFlat: { a: 14.4, b: 14.4 } })).toBe(28);
    expect(monthlyTotal(undefined)).toBeUndefined();
    const lines = costLinesOf(price, 'mainDatabase');
    const amounts = breakdownAmounts(lines, 32.5);
    expect(amounts).toEqual(['$26', '$4', '$3']);
    expect(amounts.reduce((sum, amount) => sum + Number(amount.slice(1)), 0)).toBe(33);
    // A line under a dollar would vanish in whole dollars: the bill is in cents then.
    expect(
      breakdownAmounts(
        [
          { name: 'a', priceModel: 'flat', monthly: 5.84 },
          { name: 'b', priceModel: 'flat', monthly: 0.4 }
        ],
        6.24
      )
    ).toEqual(['$5.84', '$0.40']);
  });

  it("says a resource's price the same way on a row, in its panel and on Deploy", () => {
    expect(resourcePrice(price, 'mainDatabase')).toEqual({ text: '$33/mo', amount: 32.5, usage: false });
    expect(resourcePrice(price, 'app')).toEqual({ text: 'Pay per use', usage: false });
    expect(resourcePrice(price, 'nothing')).toBeUndefined();
    expect(resourcePrice(undefined, 'app')).toBeUndefined();
  });

  it('names what a price is made of in words, the instance first', () => {
    expect(costLinesOf(price, 'mainDatabase').map(costLineLabel)).toEqual([
      'Instance db.t4g.small',
      'Public IPv4 address',
      'Storage · 20 GB'
    ]);
    expect(costLineLabel({ name: 'RDS-instance-db.t4g.small-postgres', priceModel: 'flat', quantity: 2 })).toBe(
      'Instance db.t4g.small + standby'
    );
    expect(costLineLabel({ name: 'ECS-cpu-AMD64-Linux', priceModel: 'flat', quantity: 0.5 })).toBe('CPU · 0.5 vCPU');
    expect(costLineLabel({ name: 'Some-new-product', priceModel: 'flat' })).toBe('Some new product');
  });

  it('quotes usage in the unit people quote it in', () => {
    expect(costLinesOf(price, 'app').map(usageRate)).toEqual([
      '$0.023 per GB-month',
      '$0.01 per 10K requests',
      '$0.0000167 per GB-second',
      '$0.20 per 1M requests'
    ]);
    // The real estimator prices one request; nobody reads millionths of a dollar.
    expect(usageRate({ rate: 0.0000002, unit: 'Requests' })).toBe('$0.20 per 1M requests');
  });

  it('prices a size by its own amount and any other choice by what it changes the total by', () => {
    const size = { id: 'instanceSize', control: 'size' as const, value: 'db.t4g.small' };
    expect(optionPrice(price, 'mainDatabase', size, 'db.t4g.micro')).toEqual({
      kind: 'amount',
      amount: 19.3,
      text: '$19/mo'
    });
    const standby = { id: 'multiAz', control: 'toggle' as const, value: false };
    expect(optionPrice(price, 'mainDatabase', standby, true)).toEqual({ kind: 'delta', text: '+$28/mo' });
    expect(optionPrice(price, 'mainDatabase', standby, false)).toBeUndefined();
    // Going private adds the access server: the stack's total says so, not the database's own amount.
    const access = { id: 'access', control: 'choice' as const, value: 'public' };
    expect(optionPrice(price, 'mainDatabase', access, 'private')).toEqual({ kind: 'delta', text: '+$8/mo' });
    expect(optionPrice(undefined, 'mainDatabase', access, 'private')).toBeUndefined();
  });

  it('turns "+ usage" into numbers at a few traffic levels', () => {
    expect(perMillionRequests(price.lines!.app!, 1024)).toBeCloseTo(1.867, 3);
    const resources = [{ name: 'mainDatabase' }, { name: 'app', memoryMb: 1024 }];
    // From the total the page states: with two secrets it is $33.30, not the resources' $33.
    expect(trafficExamples(price, resources, { fixed: 33.3, levels: [1_000_000] })![0]!.total).toBeCloseTo(36.17, 2);
    const examples = trafficExamples(price, resources)!;
    expect(examples.map((example) => [requestCount(example.requests), money(example.total)])).toEqual([
      ['100K', '$33'],
      ['1M', '$36'],
      ['10M', '$62']
    ]);
    // Nothing billed per request: no examples to give.
    expect(trafficExamples(price, [{ name: 'mainDatabase' }])).toBeUndefined();
  });
});

describe('the estimate every screen states', () => {
  const state = (overrides: Partial<Composition> = {}, yaml?: string): WizardState =>
    stateOf({
      resources: {
        mainDatabase: { type: 'relational-database', properties: {} },
        app: { type: 'nextjs-web', properties: {} }
      },
      configText: { yaml: yaml ?? 'resources: {}\n' },
      price,
      ...overrides
    });

  it('is the rows added up, with what is billed by use named', () => {
    expect(estimateOf(state())).toEqual({
      total: 33,
      totalText: '$33',
      usage: true,
      unpriced: [],
      shared: [],
      region: 'eu-west-1'
    });
    expect(estimateOf(stateOf({ resources: {} }))).toBeUndefined();
  });

  it('gives what the stack shares a row of its own, so the rows still add up to the total', () => {
    const shared = estimateOf(
      state({
        price: {
          ...price,
          resourceFlat: { ...price.resourceFlat, 'service discovery': 0.5 },
          byResource: { ...price.byResource, 'service discovery': '$0.50/mo' }
        }
      })
    )!;
    expect(shared.total).toBe(33.5);
    expect(shared.shared.map((part) => [part.label, part.text])).toEqual([['Service discovery', '$0.50/mo']]);
    // It is no resource of the file: it is neither unpriced nor counted among the resources.
    expect(shared.unpriced).toEqual([]);
  });

  it('says which of the secrets nobody is asked for', () => {
    expect(secretsDetail({ count: 2, generated: 0 })).toBe('AWS Secrets Manager');
    expect(secretsDetail({ count: 3, generated: 1 })).toBe('Includes database password');
    expect(secretsDetail({ count: 1, generated: 1 })).toBe('Database password');
  });

  it('counts every stored secret once, at what Secrets Manager charges', () => {
    const yaml = [
      "STRIPE: $Secret('stripe_key')",
      'AGAIN: $Secret("stripe_key")',
      "SMTP: $Secret( 'smtp.password' )",
      "NOT_ONE: $ResourceParam('mainDatabase', 'connectionString')"
    ].join('\n');
    expect(secretNamesIn(yaml)).toEqual(['stripe_key', 'smtp.password']);
    expect(secretNamesIn(undefined)).toEqual([]);
    const estimate = estimateOf(state({}, yaml))!;
    expect(estimate.secrets).toEqual({ count: 2, generated: 0, monthly: 0.8, text: '$0.80/mo' });
    expect(estimate.total).toBeCloseTo(33.8, 5);
    expect(estimate.totalText).toBe('$34');
    // From a dollar up the secrets' row is in whole dollars, and the total is the rows as they are shown: $33 + $2.
    const four = estimateOf(state({}, `${yaml}\nA: $Secret('a')\nB: $Secret('b')`))!;
    expect([four.secrets?.text, four.total, four.totalText]).toEqual(['$2/mo', 35, '$35']);
  });

  it('is a lower bound, and says so, when the file has a resource without a price', () => {
    const estimate = estimateOf(state(), ['mainDatabase', 'app', 'typo'])!;
    expect(estimate.unpriced).toEqual(['typo']);
    expect(estimate.totalText).toBe('From $33');
  });
});

describe('what a resource is, for people who know AWS', () => {
  it('says under every name what the money buys, and whether a database has a public address', () => {
    const size = [
      {
        id: 'instanceSize',
        control: 'size',
        value: 'db.t4g.micro',
        options: [{ value: 'db.t4g.micro', label: 'db.t4g.micro' }]
      },
      { id: 'storage', control: 'choice', value: 20, options: [{ value: 20, label: '20 GB' }] }
    ];
    expect(resourceFacts({ type: 'relational-database', properties: {} }, size)).toBe('t4g.micro · 20 GB · public');
    expect(
      resourceFacts({ type: 'relational-database', properties: { accessibility: { accessibilityMode: 'vpc' } } }, size)
    ).toBe('t4g.micro · 20 GB · private');
    expect(resourceFacts({ type: 'nextjs-web', properties: {} }, [])).toBe('Lambda · CloudFront · S3');
    // Its name says what the access server is for; the line under it is what the money buys, like every other row.
    expect(resourceFacts({ type: 'bastion', properties: {} }, [])).toBe('Amazon EC2');
    expect(resourceFacts({ type: 'relational-databse', properties: {} }, [])).toBe('Unknown resource type');
  });

  it('names the service behind it and sums up its size', () => {
    expect(awsServiceOf({ type: 'relational-database', properties: { engine: { type: 'postgres' } } })).toBe(
      'Amazon RDS for PostgreSQL'
    );
    expect(awsServiceOf({ type: 'nextjs-web', properties: {} })).toBe('Lambda · CloudFront · S3');
    expect(
      sizeSummary([
        {
          id: 'instanceSize',
          control: 'size',
          value: 'db.t4g.small',
          options: [{ value: 'db.t4g.small', label: 'db.t4g.small' }]
        },
        { id: 'storage', control: 'choice', value: 20, options: [{ value: 20, label: '20 GB' }] },
        { id: 'multiAz', control: 'toggle', value: true, options: [] }
      ])
    ).toBe('t4g.small · 20 GB · standby');
    expect(
      sizeSummary([
        {
          id: 'size',
          control: 'size',
          value: '0.5/1024',
          options: [{ value: '0.5/1024', label: '0.5 vCPU', detail: '1 GB' }]
        },
        { id: 'minInstances', control: 'choice', value: 2, options: [] }
      ])
    ).toBe('0.5 vCPU · 1 GB · ×2');
  });
});

const costs = (amounts: Record<string, number>) => (name: string) => amounts[name];

describe('billOrder', () => {
  it('lists the dearest first, and what has no price last', () => {
    expect(billOrder(['app', 'custom', 'cache', 'database'], costs({ app: 0, cache: 10, database: 31 }), [])).toEqual({
      order: ['database', 'cache', 'app', 'custom'],
      priced: ['database', 'cache', 'app']
    });
  });

  it('keeps every line where it is when a price changes', () => {
    const { order } = billOrder(['app', 'cache', 'database'], costs({ app: 0, cache: 200, database: 31 }), [
      'database',
      'cache',
      'app'
    ]);
    expect(order).toEqual(['database', 'cache', 'app']);
  });

  it('puts a new resource before the first that costs less, and drops one that is gone', () => {
    const { order } = billOrder(['app', 'bastion', 'database'], costs({ app: 0, bastion: 13, database: 31 }), [
      'database',
      'cache',
      'app'
    ]);
    expect(order).toEqual(['database', 'bastion', 'app']);
  });

  it('orders by price once there are prices', () => {
    const before = billOrder(['app', 'database'], costs({}), []);
    expect(before.order).toEqual(['app', 'database']);
    expect(billOrder(['app', 'database'], costs({ app: 0, database: 31 }), before.priced).order).toEqual([
      'database',
      'app'
    ]);
  });
});

describe('the price of a stage that sleeps', () => {
  const stateWith = (sleep: Price['sleep']): WizardState =>
    stateOf({
      configText: { yaml: "value: $Secret('stripe.key')" },
      resources: {
        mainDatabase: { type: 'relational-database', properties: {} },
        app: { type: 'nextjs-web', properties: {} }
      },
      price: { ...price, resourceFlat: { mainDatabase: 32.5, app: 21.57 }, ...(sleep === undefined ? {} : { sleep }) }
    });

  it('is the rows with what stops taken off, beside the awake total it does not change', () => {
    const asleep = estimateOf(
      stateWith({ resourceFlat: { mainDatabase: 6.55, app: 0 }, savesMonthly: 47, databases: 1 })
    )!;
    const awake = estimateOf(stateWith(undefined))!;
    expect(awake.asleepText).toBeUndefined();
    // $33 + $22 + $0.40 awake; $7 + $0.40 asleep.
    expect([awake.totalText, asleep.totalText, asleep.asleepText]).toEqual(['$55', '$55', '$7']);
  });
});

describe("Review's total", () => {
  it('is approximate, also when a part has no price', () => {
    expect(roughly('$32')).toBe('About $32');
    expect(roughly('From $6')).toBe('From about $6');
  });
});
