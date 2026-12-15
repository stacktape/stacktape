import { comparePage } from '../page.ts';
import copy from './flightcontrol.copy.json' with { type: 'json' };
import { AWS_PRICES, STACKTAPE_CONFIG } from './shared.ts';

/*
 * Stacktape vs Flightcontrol. Every word a visitor reads in the page's parts is a slot in `flightcontrol.copy.json`; this file says
 * which slots the page has, in which order, and who is better in a row.
 */

/** Small production from images that are already built, checked against Flightcontrol's published schema. */
const CONFIG = `{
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

export const flightcontrol = comparePage(copy, {
  slug: 'stacktape-vs-flightcontrol',
  published: '2026-12-16',
  modified: '2026-12-16',
  checked: '16 December 2026',
  tapes: {
    hero: 'Flightcontrol',
    engine: 'AWS CloudFormation',
    speed: '4.1 s',
    facts: 'Feature',
    also: 'Also',
    app: 'both',
    cost: 'small and medium',
    rivalWins: 'fits better',
    migrate: 'Flightcontrol'
  },
  engine: {
    // Its service works on the account from outside, through an IAM role.
    rivalInAws: ['state', 'aws'],
    facts: ['events', 'direct', 'lock', 'protect', 'extend'],
    dated: true
  },
  facts: {
    plans: {
      free: 'own',
      account: 'own',
      signup: 'own',
      previews: 'own',
      sso: 'own',
      roles: 'own',
      fee: null
    },
    data: {
      aurora: 'own',
      dynamodb: 'own',
      opensearch: 'own',
      mongo: 'own',
      sqs: 'own',
      sns: 'own',
      stepfunctions: 'own',
      engines: 'own',
      cache: 'rival'
    },
    deploy: {
      update: 'own',
      laptop: 'own',
      rollback: 'own',
      build: 'own',
      migrations: null,
      runner: null,
      git: 'rival'
    },
    config: {
      format: 'own',
      extend: 'own',
      types: 'own',
      agents: null
    },
    compute: {
      nextjs: 'own',
      lb: 'own',
      spot: 'own',
      lambda: null,
      ecs: 'rival'
    },
    security: {
      bastion: 'own',
      waf: 'own',
      cognito: 'own',
      soc2: 'rival'
    },
    running: {
      idle: 'own',
      natdefault: 'own',
      shell: 'own',
      budgets: 'rival'
    }
  },
  also: [
    'errors',
    'incidents',
    'spend',
    'savings',
    'sleep',
    'receipt',
    'uptime',
    'restore',
    'redrive',
    'rescan',
    'tunnel',
    'emulators'
  ],
  app: { own: STACKTAPE_CONFIG, rival: { file: 'flightcontrol.json', code: CONFIG } },
  // Starter with eight services, and a NAT gateway in each of the two environments.
  cost: { fee: 157, extraAws: 73, notes: ['cli', 'solo'] },
  rivalWins: ['replicas', 'gitlab', 'soc2'],
  map: ['env', 'web', 'private', 'worker', 'lambda', 'cron', 'static', 's3', 'rds', 'cache'],
  faq: ['available', 'import', 'cheaper', 'leave', 'data'],
  sources: {
    pricing: 'https://www.flightcontrol.dev/pricing',
    services: 'https://www.flightcontrol.dev/docs/concepts/services',
    schema: 'https://app.flightcontrol.dev/schema.json',
    rollbacks: 'https://www.flightcontrol.dev/docs/guides/advanced/rollback',
    capacity: 'https://www.flightcontrol.dev/docs/guides/advanced/ecs-managed-instances',
    security: 'https://www.flightcontrol.dev/docs/security',
    signup: 'https://app.flightcontrol.dev/signup',
    ...AWS_PRICES
  }
});
