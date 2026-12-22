import { describe, expect, it } from 'bun:test';
import type { WizardState } from '../session';
import { revealPlan } from './resource-story';

const YAML = `projectName: shop
region: eu-west-1
resources:
  mainDatabase:
    type: relational-database
    properties:
      engine:
        type: postgres
  databaseBastion:
    type: bastion
  app:
    type: nextjs-web
    properties:
      appDirectory: .
scripts:
  migrate:
    type: local-script
`;

const state = (overrides: Partial<WizardState> = {}): WizardState => ({
  phase: 'reviewing',
  projectName: 'shop',
  timeline: [],
  answers: {},
  facts: {
    services: [
      {
        name: 'app',
        path: '.',
        language: 'typescript',
        framework: 'nextjs',
        exposesHttp: true,
        executionModel: 'long-running',
        source: 'probe',
        evidence: [
          { file: 'package.json', line: 6, quote: '"start":', field: 'startCommand' } as never,
          { file: 'package.json', line: 27, quote: '"next"' }
        ],
        environmentVariables: [
          { name: 'AUTH_SECRET', role: 'third-party-secret' },
          { name: 'STRIPE_SECRET_KEY', role: 'third-party-secret' },
          { name: 'BASE_URL', role: 'runtime-config' }
        ]
      } as never
    ],
    dependencies: [
      { name: 'mainDatabase', kind: 'postgres', consumedBy: ['app'], source: 'probe', evidence: [] },
      { name: 'broker', kind: 'amqp', consumedBy: ['app'], source: 'probe', evidence: [] }
    ],
    existingDeployments: [],
    decisions: []
  },
  composition: {
    resources: {
      mainDatabase: { type: 'relational-database', properties: { engine: { type: 'postgres' } } },
      databaseBastion: { type: 'bastion', properties: {} },
      app: { type: 'nextjs-web', properties: {} }
    },
    provenance: {
      mainDatabase: {
        reason: 'Your code connects to a Postgres database.',
        evidence: [{ file: 'package.json', line: 29, quote: '"postgres"' }]
      },
      app: {
        reason: 'Stacktape has first-class support for Next.js, which handles its build output.',
        evidence: [{ file: 'package.json', line: 6, quote: '"start":' }]
      }
    },
    gaps: [],
    unsetSettings: [],
    deployable: true,
    price: {
      monthly: '$19/mo',
      byResource: { mainDatabase: '$15/mo', databaseBastion: '$3.80/mo', app: 'pay-per-use' },
      region: 'eu-west-1'
    },
    configText: { yaml: YAML }
  },
  ...overrides
});

describe('the reveal', () => {
  it('names each resource and gives its price', () => {
    const plan = revealPlan(state())!;
    expect(plan.steps.map((story) => story.name).toSorted()).toEqual(['app', 'databaseBastion', 'mainDatabase']);
    expect(plan.steps.find((story) => story.name === 'app')).toMatchObject({
      plainName: 'Next.js site',
      priceLabel: 'Pay per use'
    });
    expect(plan.steps.find((story) => story.name === 'mainDatabase')).toMatchObject({
      plainName: 'Postgres database',
      priceLabel: '$15/mo'
    });
  });

  it('goes down the bill: the dearest resource first', () => {
    const base = state();
    const resourceFlat = { mainDatabase: 15, databaseBastion: 3.8, app: 20 };
    const priced = { ...base.composition!, price: { ...base.composition!.price!, resourceFlat } };
    expect(revealPlan({ ...base, composition: priced })!.steps.map((story) => story.name)).toEqual([
      'app',
      'mainDatabase',
      'databaseBastion'
    ]);
  });

  it('is absent until there are resources', () => {
    const { composition: _composition, ...analysing } = state();
    expect(revealPlan({ ...analysing, phase: 'analysing' })).toBeUndefined();
  });
});
