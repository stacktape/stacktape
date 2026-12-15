import { billFor } from '../../pricing/fee.ts';
import { cell, slots } from '../copy.ts';
import type { ComparePage, FactRow, Size } from '../types.ts';
import copy from './flightcontrol-ravion.copy.json' with { type: 'json' };

/*
 * Stacktape vs Flightcontrol and Ravion: two separate products, each with its own column. Every word a visitor reads is
 * a slot in `flightcontrol-ravion.copy.json`; this file says where each slot goes and holds the two config files and
 * the numbers the cost chart draws, which are the fact sheet's cost model.
 */
const t = slots(copy);

const [STACKTAPE, FLIGHTCONTROL, RAVION] = [0, 1, 2];

const row = (id: string, ...better: number[]): FactRow => ({
  label: t(`${id}.label`),
  own: cell(t(`${id}.stacktape`)),
  rivals: [cell(t(`${id}.flightcontrol`)), cell(t(`${id}.ravion`))],
  better
});

/**
 * One size of the app. Flightcontrol adds a NAT gateway to each of the two environments, $73 a month; its fee and
 * Ravion's are flat for this app.
 */
const size = (id: string, aws: number): Size => ({
  name: t(`cost.table.${id}.label`),
  own: { aws, fee: billFor(aws).fee },
  rivals: [
    { aws: aws + 73, fee: 157 },
    { aws, fee: 135 }
  ]
});

const costRow = (id: string, better: number): FactRow => {
  const bill = (column: string) => ({
    text: t(`cost.table.${id}.${column}`),
    detail: t(`cost.table.${id}.${column}.split`)
  });
  return {
    label: t(`cost.table.${id}.label`),
    own: bill('stacktape'),
    rivals: [bill('flightcontrol'), bill('ravion')],
    better: [better]
  };
};

const AWS_PRICES = 'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws';

/** The app every platform deploys: a web service, a worker, PostgreSQL and a Valkey node. */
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

/** Small production from images that are already built, checked against Flightcontrol's published schema. */
const FLIGHTCONTROL_CONFIG = `{
  "$schema": "https://app.flightcontrol.dev/schema.json",
  "environments": [{
    "id": "production", "name": "Production", "region": "us-east-1",
    "source": { "branch": "main" },
    "envVariables": {
      "DATABASE_URL": { "fromService": { "id": "db", "value": "dbConnectionString" } },
      "REDIS_URL": { "fromService": { "id": "cache", "value": "connectionString" } }
    },
    "services": [{
      "id": "web", "name": "Web", "type": "web",
      "target": { "type": "fargate" }, "cpu": 0.25, "memory": 0.5,
      "buildType": "fromRepository",
      "containerImage": {
        "registryId": "ecr-example", "repository": "app-web", "tag": "v1"
      }
    }, {
      "id": "worker", "name": "Worker", "type": "worker",
      "target": { "type": "fargate" }, "cpu": 0.25, "memory": 0.5,
      "buildType": "fromRepository",
      "containerImage": {
        "registryId": "ecr-example", "repository": "app-worker", "tag": "v1"
      }
    }, {
      "id": "db", "name": "Postgres", "type": "rds", "engine": "postgres",
      "engineVersion": "16", "instanceSize": "db.t4g.micro", "storageType": "gp3",
      "storage": 20, "private": true, "encryptionAtRest": true
    }, {
      "id": "cache", "name": "Cache", "type": "elasticache", "engine": "valkey",
      "engineVersion": "8.0", "instanceSize": "cache.t4g.micro",
      "numberOfReplicas": 0
    }]
  }]
}`;

export const flightcontrolRavion: ComparePage = {
  slug: 'stacktape-vs-flightcontrol-ravion',
  meta: { title: t('meta.title'), description: t('meta.description') },
  published: '2026-12-14',
  modified: '2026-12-15',
  checked: '15 December 2026',
  names: { own: t('table.col.stacktape'), rivals: [t('table.col.flightcontrol'), t('table.col.ravion')] },

  hero: {
    title: { text: t('hero.h1'), tape: 'Flightcontrol and Ravion' },
    lede: t('hero.lede'),
    fits: ['stacktape', 'flightcontrol', 'ravion'].map((product) => ({
      title: t(`hero.fit.${product}.title`),
      line: t(`hero.fit.${product}.1`)
    })),
    disclosure: t('hero.disclosure'),
    actions: { cli: t('hero.cta.primary'), cost: t('hero.cta.secondary') }
  },

  facts: {
    title: { text: t('table.title'), tape: 'Feature' },
    rows: [
      row('table.row.free', STACKTAPE),
      row('table.row.laptop', STACKTAPE),
      row('table.row.idle', STACKTAPE),
      row('table.row.previews', STACKTAPE),
      row('table.row.sso', STACKTAPE),
      row('table.row.nextjs', STACKTAPE),
      row('table.row.events', STACKTAPE),
      row('table.row.data', STACKTAPE),
      row('table.row.signup', STACKTAPE, RAVION),
      row('table.row.git'),
      // Which fee is lower depends on the AWS bill; the cost part shows where it changes.
      row('table.row.fee'),
      row('table.row.terraform', RAVION),
      row('table.row.soc2', FLIGHTCONTROL, RAVION)
    ],
    note: t('table.note')
  },

  more: ['resources', 'control', 'local', 'errors', 'agents'].map((part) => ({
    title: t(`more.${part}.title`),
    body: t(`more.${part}.body`)
  })),

  app: {
    title: { text: t('app.title'), tape: 'all three' },
    opener: t('app.opener'),
    own: { file: 'stacktape.ts', code: CONFIG, caption: t('app.config.stacktape.caption') },
    rival: { file: 'flightcontrol.json', code: FLIGHTCONTROL_CONFIG, caption: t('app.config.flightcontrol.caption') },
    parts: {
      name: t('app.config.ravion.name'),
      unit: t('app.config.ravion.unit'),
      items: [
        { name: 'rvn-aws-network', price: '$5' },
        { name: 'rvn-ecs-cluster', price: '$5' },
        { name: 'rvn-ecs-web', price: '$30' },
        { name: 'rvn-ecs-worker', price: '$30' },
        { name: 'rvn-rds', price: '$5' },
        { name: 'rvn-elasticache', price: '$5' }
      ],
      caption: t('app.config.ravion.caption')
    },
    run: { title: t('app.run.title'), rows: [row('app.run.compute'), row('app.run.lb'), row('app.run.nat')] }
  },

  cost: {
    title: { text: t('cost.title'), tape: 'small and medium' },
    opener: t('cost.opener'),
    chart: {
      title: t('cost.chart.y'),
      aws: t('cost.chart.aws'),
      fee: t('cost.chart.fee'),
      takeaway: t('cost.chart.takeaway')
    },
    sizes: [size('small', 145.38), size('medium', 375.16), size('large', 1679.01)],
    table: {
      corner: t('cost.table.col.1'),
      rows: [costRow('small', STACKTAPE), costRow('medium', STACKTAPE), costRow('large', RAVION)]
    },
    notes: [t('cost.note.cli'), t('cost.note.solo'), t('cost.note.annual')],
    assumptions: { title: t('cost.assumptions.title'), body: t('cost.assumptions.body') }
  },

  rivalWins: {
    title: { text: t('others.title'), tape: 'fits better' },
    items: [t('others.item.replicas'), t('others.item.terraform')]
  },

  migrate: {
    title: { text: t('migrate.title'), tape: 'Flightcontrol or Ravion' },
    steps: [1, 2, 3].map((step) => t(`migrate.step.${step}`)),
    map: {
      columns: [1, 2, 3, 4].map((column) => t(`migrate.map.col.${column}`)),
      rows: ['env', 'web', 'worker', 'lambda', 'static', 's3', 'rds', 'cache', 'cron'].map((part) =>
        ['flightcontrol', 'ravion', 'stacktape', 'check'].map((column) => t(`migrate.map.${part}.${column}`))
      )
    }
  },

  faq: {
    title: t('faq.title'),
    items: ['available', 'cheaper', 'terraform', 'leave', 'data'].map((question) => ({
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
        { label: 'Flightcontrol pricing', href: 'https://www.flightcontrol.dev/pricing' },
        { label: 'Flightcontrol docs', href: 'https://www.flightcontrol.dev/docs' },
        { label: 'Flightcontrol config schema', href: 'https://app.flightcontrol.dev/schema.json' },
        { label: 'Flightcontrol sign-up form', href: 'https://app.flightcontrol.dev/signup' },
        { label: 'Ravion pricing', href: 'https://www.ravion.com/pricing' },
        { label: 'Ravion module library', href: 'https://www.ravion.com/docs/module-definitions/standard-library' },
        { label: 'Ravion: moving from Flightcontrol', href: 'https://www.ravion.com/docs/migrate/from-flightcontrol' },
        { label: 'About Ravion', href: 'https://www.ravion.com/about' },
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
