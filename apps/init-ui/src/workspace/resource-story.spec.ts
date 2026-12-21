import { describe, expect, it } from 'bun:test';
import type { WizardState } from '../session';
import {
  bestEvidence,
  citationOf,
  evidenceSays,
  lineRange,
  locate,
  quoteLabel,
  quotedOn,
  revealPlan,
  stepDuration,
  storyOf
} from './resource-story';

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

describe('the line that shows why', () => {
  it('prefers the line naming the framework over build details', () => {
    expect(bestEvidence(state(), 'app')).toEqual({ file: 'package.json', line: 27, quote: '"next"' });
  });

  it('uses the composition’s first citation for anything else', () => {
    expect(bestEvidence(state(), 'mainDatabase')).toEqual({ file: 'package.json', line: 29, quote: '"postgres"' });
    expect(bestEvidence(state(), 'databaseBastion')).toBeUndefined();
  });

  it.each([
    ['"postgres"', 'postgres'],
    ['"build":', 'build'],
    ['app = FastAPI(', 'app = FastAPI('],
    ['  image: postgres:18 ', 'image: postgres:18']
  ])('shows %p as %p', (quote, label) => {
    expect(quoteLabel(quote)).toBe(label);
  });
});

describe('the reveal', () => {
  it('tells each resource with why it is there and its price', () => {
    const plan = revealPlan(state())!;
    expect(plan.steps.map((story) => story.name).toSorted()).toEqual(['app', 'databaseBastion', 'mainDatabase']);
    expect(plan.steps.find((story) => story.name === 'app')).toMatchObject({
      plainName: 'Next.js site',
      reason: 'Detected Next.js app',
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

  it.each([
    [1, 1000],
    [4, 1000],
    [5, 800],
    [20, 600]
  ])('gives %p resources %p ms each', (count, duration) => {
    expect(stepDuration(count)).toBe(duration);
  });
});

describe('checking a citation against its file', () => {
  const GO_MOD = [
    'module github.com/evrone/go-clean-template',
    '',
    'require (',
    '\tgithub.com/exaring/otelpgx v0.11.1',
    '\tgithub.com/jackc/pgx/v5 v5.10.0',
    ')'
  ];
  const PRISMA = [
    'generator client {',
    '  provider        = "prisma-client-js"',
    '}',
    '',
    'datasource db {',
    '  provider = "sqlite"',
    '  url      = env("DATABASE_URL")',
    '}'
  ];

  it.each([
    ['pgx', 'github.com/jackc/pgx/v5 v5.10.0', true],
    ['pgx', 'github.com/exaring/otelpgx v0.11.1', false],
    ['"postgres"', '    "postgres": "^3.4.5",', true],
    ['provider        =', '  provider = "sqlite"', true],
    ['url      = env(', '  url      = env("DATABASE_URL")', true],
    ['app:', '  webapp:', false]
  ])('finds %p in %p: %p', (quote, line, expected) => {
    expect(quotedOn(line, quote)).toBe(expected);
  });

  it('moves a citation to the line that says it as a word, nearest first', () => {
    expect(locate(GO_MOD, { file: 'go.mod', line: 4, quote: 'pgx' })).toBe(5);
  });

  it('keeps a citation whose line says it', () => {
    expect(locate(PRISMA, { file: 'schema.prisma', line: 7, quote: 'url      = env(' })).toBe(7);
  });

  it('prefers the line with the hint when the quote is on several', () => {
    expect(locate(PRISMA, { file: 'schema.prisma', line: 2, quote: 'provider        =' }, 'sqlite')).toBe(6);
    expect(locate(PRISMA, { file: 'schema.prisma', line: 2, quote: 'provider        =' })).toBe(2);
  });

  it('keeps the cited line when the quote is nowhere in the file', () => {
    expect(locate(GO_MOD, { file: 'go.mod', line: 3, quote: 'lib/pq' })).toBe(3);
  });

  it('lights cited lines next to the main one together, with their text', () => {
    const story = {
      name: 'sqliteData',
      type: 'efs-filesystem',
      plainName: 'Persistent disk',
      hint: 'sqlite',
      evidence: { file: 'prisma/schema.prisma', line: 7, quote: 'url      = env(' },
      citations: [
        { file: 'prisma/schema.prisma', line: 7, quote: 'url      = env(' },
        { file: 'prisma/schema.prisma', line: 2, quote: 'provider        =' },
        { file: '.env.example', line: 3, quote: 'DATABASE_URL=' }
      ]
    };
    story.evidence = story.citations[0]!;
    const file = {
      path: 'prisma/schema.prisma',
      status: 'shown' as const,
      text: PRISMA.join('\n'),
      lineCount: PRISMA.length,
      truncated: false,
      masked: false
    };
    expect(citationOf(story, file)).toEqual({
      file: 'prisma/schema.prisma',
      line: 7,
      lines: [6, 7],
      text: ['provider = "sqlite"', 'url      = env("DATABASE_URL")']
    });
    expect(citationOf(story, undefined)).toBeUndefined();
  });

  it('orders lit lines by number when they cross from one digit to two', () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
    lines[8] = 'datasource db {';
    lines[9] = '  url = env("DATABASE_URL")';
    const evidence = { file: 'schema.prisma', line: 10, quote: 'url = env(' };
    const story = {
      name: 'mainDatabase',
      type: 'relational-database',
      plainName: 'Database',
      evidence,
      citations: [evidence, { file: 'schema.prisma', line: 9, quote: 'datasource db' }]
    };
    const file = {
      path: 'schema.prisma',
      status: 'shown' as const,
      text: lines.join('\n'),
      lineCount: lines.length,
      truncated: false,
      masked: false
    };
    expect(citationOf(story, file)?.lines).toEqual([9, 10]);
    expect(lineRange(citationOf(story, file), evidence)).toBe('9–10');
  });

  it('knows the dependency a resource stands for, and the resources Stacktape adds for another', () => {
    const shop = state();
    expect(storyOf(shop, 'app', shop.composition!.resources.app!).hint).toBe('next');
    expect(storyOf(shop, 'databaseBastion', shop.composition!.resources.databaseBastion!).designChoice).toBeUndefined();
    const withBastion = state({
      composition: {
        ...shop.composition!,
        provenance: {
          ...shop.composition!.provenance,
          databaseBastion: {
            reason: 'A jump box.',
            evidence: [{ file: 'package.json', line: 29, quote: '"postgres"' }]
          }
        }
      }
    });
    expect(
      storyOf(withBastion, 'databaseBastion', withBastion.composition!.resources.databaseBastion!).designChoice
    ).toBe('to reach your private database');
  });
});

const data = (technology: string, type = 'relational-database') => ({ type, technology, hint: 'postgres' });
const app = (technology: string, hint: string) => ({ type: 'web-service', technology, hint });

describe('what the evidence shows, in plain words', () => {
  it.each([
    [data('Postgres'), { file: 'package.json', line: 29, quote: '"postgres"' }, 'Postgres driver'],
    [data('Postgres'), { file: 'go.mod', line: 22, quote: 'pgx' }, 'Postgres driver'],
    [data('Postgres'), { file: 'compose.yml', line: 4, quote: 'image: postgres:18' }, 'Postgres container'],
    [data('Postgres'), { file: 'deploy/docker-compose.yml', line: 52, quote: 'image: postgres' }, 'Postgres container'],
    [data('Postgres'), { file: '.env.example', line: 3, quote: 'POSTGRES_URL=' }, '`POSTGRES_URL` env var'],
    [
      { type: 'efs-filesystem', technology: 'SQLite', hint: 'sqlite' },
      { file: 'prisma/schema.prisma', line: 6, quote: 'provider        =' },
      'SQLite datasource'
    ],
    [
      { type: 'redis-cluster', technology: 'Redis', hint: 'redis' },
      { file: 'package.json', line: 9, quote: '"ioredis"' },
      'Redis client'
    ],
    [
      { type: 'bucket', hint: 'object-storage' },
      { file: '.env.example', line: 29, quote: 'BUCKET_NAME=' },
      '`BUCKET_NAME` env var'
    ],
    [app('Next.js', 'next'), { file: 'package.json', line: 27, quote: '"next"' }, 'Next.js dependency'],
    [app('Fiber', 'fiber'), { file: 'go.mod', line: 20, quote: 'fiber' }, 'Fiber dependency'],
    [app('React', 'react'), { file: 'frontend/package.json', line: 7, quote: '"vite"' }, '`vite` dependency'],
    [app('FastAPI', 'fastapi'), { file: 'backend/app/main.py', line: 17, quote: 'app = FastAPI(' }, 'FastAPI app'],
    // Nothing a person would name: the page quotes the line.
    [app('FastAPI', 'fastapi'), { file: 'backend/Dockerfile', line: 1, quote: 'FROM python:3.14' }, undefined],
    [app('Go', 'go'), { file: 'cmd/app/main.go', line: 18, quote: 'app.Run(cfg)' }, undefined],
    [{ type: 'web-service' }, { file: 'package.json', line: 27, quote: '"next"' }, undefined]
  ])('%j citing %j says %p', (story, evidence, says) => {
    expect(evidenceSays(story, evidence)).toBe(says);
  });

  it('knows what the resources of a recorded app are built from', () => {
    const shop = state();
    expect(storyOf(shop, 'app', shop.composition!.resources.app!).technology).toBe('Next.js');
    expect(storyOf(shop, 'mainDatabase', shop.composition!.resources.mainDatabase!).technology).toBe('Postgres');
  });
});
