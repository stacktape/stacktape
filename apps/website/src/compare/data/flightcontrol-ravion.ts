import { slots } from '../copy';
import type { ComparePage, FactRow } from '../types';
import copy from './flightcontrol-ravion.copy.json' with { type: 'json' };

/*
 * Stacktape vs Flightcontrol and Ravion. Every word a visitor reads is a slot in `flightcontrol-ravion.copy.json`;
 * this file only says where each slot goes. The numbers the cost chart draws are the fact sheet's cost model: three
 * sizes of one app with the same AWS bill on both platforms, and Ravion Team's flat fee for it.
 */
const t = slots(copy);

const row = (id: string, better?: FactRow['better']): FactRow => ({
  label: t(`${id}.label`),
  own: t(`${id}.stacktape`),
  rival: t(`${id}.ravion`),
  better
});

const AWS_PRICES = 'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws';

/** The app both platforms deploy: a web service, a worker, PostgreSQL and a Valkey node. */
const CONFIG = `import {
  defineConfig, JsBundleImagePackaging, RdsEnginePostgres, Redis,
  RelationalDatabase, WebService, WorkerService, $Secret
} from 'stacktape';

export default defineConfig(() => {
  const database = new RelationalDatabase({
    credentials: { masterUserPassword: $Secret('database', 'password') },
    engine: new RdsEnginePostgres({
      version: '16',
      primaryInstance: { instanceSize: 'db.t4g.micro' }
    })
  });

  const cache = new Redis({
    defaultUserPassword: $Secret('redis', 'password'),
    engine: { type: 'valkey', properties: { instanceSize: 'cache.t4g.micro' } }
  });

  const api = new WebService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/server.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    connectTo: [database, cache]
  });

  const worker = new WorkerService({
    packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
    resources: { cpu: 0.25, memory: 512 },
    connectTo: [database, cache]
  });

  return { resources: { database, cache, api, worker } };
});`;

export const flightcontrolRavion: ComparePage = {
  slug: 'stacktape-vs-flightcontrol-ravion',
  meta: { title: t('meta.title'), description: t('meta.description') },
  published: '2026-12-14',
  modified: '2026-12-14',
  checked: '14 December 2026',
  names: { own: t('table.col.stacktape'), rival: t('table.col.ravion') },

  hero: {
    title: { text: t('hero.h1'), tape: 'Flightcontrol and Ravion' },
    lede: t('hero.lede'),
    fits: [
      {
        title: t('hero.fit.stacktape.title'),
        lines: [t('hero.fit.stacktape.1'), t('hero.fit.stacktape.2'), t('hero.fit.stacktape.3')],
        own: true
      },
      {
        title: t('hero.fit.ravion.title'),
        lines: [t('hero.fit.ravion.1'), t('hero.fit.ravion.2'), t('hero.fit.ravion.3')]
      }
    ],
    disclosure: t('hero.disclosure'),
    actions: { cli: t('hero.cta.primary'), cost: t('hero.cta.secondary') }
  },

  status: {
    title: { text: t('status.title'), tape: 'Ravion' },
    body: t('status.body'),
    steps: [t('status.step.1'), t('status.step.2'), t('status.step.3')]
  },

  facts: {
    title: { text: t('table.title'), tape: 'fact by fact' },
    opener: t('table.opener'),
    rows: [
      row('table.row.free', 'own'),
      row('table.row.laptop', 'own'),
      row('table.row.previews', 'own'),
      row('table.row.idle', 'own'),
      row('table.row.nextjs', 'own'),
      row('table.row.events', 'own'),
      row('table.row.data', 'own'),
      row('table.row.local', 'own'),
      row('table.row.sso', 'own'),
      row('table.row.mcp', 'own'),
      row('table.row.extend', 'own'),
      row('table.row.license', 'own'),
      row('table.row.git'),
      row('table.row.access'),
      // Which fee is lower depends on the AWS bill; the cost part shows where it changes.
      row('table.row.fee'),
      row('table.row.terraform', 'rival'),
      row('table.row.k8s', 'rival'),
      row('table.row.soc2', 'rival')
    ]
  },

  app: {
    title: { text: t('app.title'), tape: 'four resources' },
    opener: t('app.opener'),
    body: t('app.body'),
    own: { file: 'stacktape.ts', code: CONFIG, caption: t('app.config.stacktape.caption') },
    rival: {
      name: 'Ravion modules',
      unit: 'Team, per month',
      parts: [
        { name: 'rvn-aws-network', price: '$5' },
        { name: 'rvn-ecs-cluster', price: '$5' },
        { name: 'rvn-ecs-web', price: '$30' },
        { name: 'rvn-ecs-worker', price: '$30' },
        { name: 'rvn-rds', price: '$5' },
        { name: 'rvn-elasticache', price: '$5' }
      ],
      caption: t('app.config.ravion.caption')
    },
    run: {
      title: t('app.run.title'),
      rows: [row('app.run.lb'), row('app.run.network'), row('app.run.state'), row('app.run.later')]
    },
    idle: { title: t('app.idle.title'), own: 12.66, rival: 36.39, caption: t('app.idle.caption') }
  },

  cost: {
    title: { text: t('cost.title'), tape: '$465/month' },
    opener: t('cost.opener'),
    chart: {
      x: t('cost.chart.x'),
      y: t('cost.chart.y'),
      maxSpend: 2000,
      maxFee: 600,
      own: t('cost.chart.series.stacktape'),
      rival: t('cost.chart.series.ravion'),
      rivalFee: 135,
      crossover: t('cost.chart.crossover'),
      freeLimit: t('cost.chart.freeLimit'),
      takeaway: t('cost.chart.takeaway')
    },
    sizes: [
      { name: t('cost.table.small.label'), aws: 145.38 },
      { name: t('cost.table.medium.label'), aws: 375.16 },
      { name: t('cost.table.large.label'), aws: 1679.01 }
    ],
    table: {
      columns: [1, 2, 3, 4, 5, 6].map((column) => t(`cost.table.col.${column}`)),
      rows: ['small', 'medium', 'large'].map((size) => ({
        label: t(`cost.table.${size}.label`),
        cells: [2, 3, 4, 5, 6].map((column) => t(`cost.table.${size}.${column}`))
      }))
    },
    notes: [t('cost.note.cli'), t('cost.note.solo'), t('cost.note.annual'), t('cost.note.growth'), t('cost.note.sso')],
    assumptions: { title: t('cost.assumptions.title'), body: t('cost.assumptions.body') }
  },

  more: ['resources', 'deploy', 'local', 'control', 'after'].map((part) => ({
    title: t(`more.${part}.title`),
    body: t(`more.${part}.body`)
  })),

  migrate: {
    title: { text: t('migrate.title'), tape: 'Flightcontrol or Ravion' },
    opener: t('migrate.opener'),
    steps: [1, 2, 3, 4].map((step) => t(`migrate.step.${step}`)),
    map: {
      columns: [1, 2, 3, 4].map((column) => t(`migrate.map.col.${column}`)),
      rows: ['env', 'web', 'worker', 'lambda', 'static', 's3', 'rds', 'cache', 'cron'].map((part) =>
        ['flightcontrol', 'ravion', 'stacktape', 'check'].map((column) => t(`migrate.map.${part}.${column}`))
      )
    },
    note: t('migrate.note')
  },

  rivalWins: {
    title: { text: t('ravion.title'), tape: 'the better choice' },
    items: ['spend', 'replicas', 'terraform', 'k8s', 'solo', 'soc2'].map((item) => t(`ravion.item.${item}`)),
    also: t('ravion.also')
  },

  faq: {
    title: t('faq.title'),
    items: ['shutdown', 'cheaper', 'account', 'terraform', 'leave', 'data'].map((question) => ({
      q: t(`faq.${question}.q`),
      a: t(`faq.${question}.a`)
    }))
  },

  closing: {
    title: { text: t('closing.title'), tape: 'one service' },
    line: t('closing.line'),
    actions: { signUp: t('closing.cta.primary'), cli: t('closing.cta.secondary') },
    sources: {
      line: t('closing.sources'),
      links: [
        { label: 'Ravion pricing', href: 'https://www.ravion.com/pricing' },
        { label: 'Ravion module library', href: 'https://www.ravion.com/docs/module-definitions/standard-library' },
        { label: 'Ravion: moving from Flightcontrol', href: 'https://www.ravion.com/docs/migrate/from-flightcontrol' },
        { label: 'About Ravion', href: 'https://www.ravion.com/about' },
        { label: 'Ravion announcement', href: 'https://x.com/flybayer/status/2085350270389657684' },
        { label: 'Flightcontrol sign-up form', href: 'https://app.flightcontrol.dev/signup' },
        { label: 'Stacktape pricing', href: '/pricing' },
        { label: 'Stacktape docs', href: 'https://docs.stacktape.com' },
        { label: 'AWS prices: ECS', href: `${AWS_PRICES}/AmazonECS/20261210175500/us-east-1/index.csv` },
        { label: 'AWS prices: load balancers', href: `${AWS_PRICES}/AWSELB/20261210175411/us-east-1/index.csv` },
        { label: 'AWS prices: VPC', href: `${AWS_PRICES}/AmazonVPC/20261210175546/us-east-1/index.csv` },
        { label: 'AWS prices: RDS', href: `${AWS_PRICES}/AmazonRDS/20261211215908/us-east-1/index.csv` },
        {
          label: 'AWS prices: ElastiCache',
          href: `${AWS_PRICES}/AmazonElastiCache/20261210175511/us-east-1/index.csv`
        },
        { label: 'AWS prices: API Gateway', href: `${AWS_PRICES}/AmazonApiGateway/20261210175445/us-east-1/index.csv` }
      ]
    }
  }
};
