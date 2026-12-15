import { comparePage } from '../page.ts';
import copy from './ravion.copy.json' with { type: 'json' };
import { AWS_PRICES, STACKTAPE_CONFIG } from './shared.ts';

/*
 * Stacktape vs Ravion. Every word a visitor reads in the page's parts is a slot in `ravion.copy.json`; this file says
 * which slots the page has, in which order, and who is better in a row.
 */

export const ravion = comparePage(copy, {
  slug: 'stacktape-vs-ravion',
  published: '2026-12-16',
  modified: '2026-12-16',
  checked: '16 December 2026',
  tapes: {
    hero: 'Ravion',
    engine: 'CloudFormation',
    speed: '4.1 s',
    facts: 'Feature',
    also: 'Also',
    app: 'both',
    cost: 'small and medium',
    rivalWins: 'fits better',
    migrate: 'Ravion'
  },
  engine: {
    // Plan and apply run in the customer's account, and Ravion keeps the state unless told otherwise.
    rivalInAws: ['engine', 'aws'],
    facts: ['state', 'rollback', 'stack', 'events', 'extend']
  },
  facts: {
    plans: {
      free: 'own',
      account: 'own',
      previews: 'own',
      sso: 'own',
      fee: null
    },
    data: {
      sqs: 'own',
      sns: 'own',
      stepfunctions: 'own',
      opensearch: 'own',
      mongo: 'own',
      dynamodb: 'own',
      aurora: 'own',
      cache: 'rival'
    },
    deploy: {
      update: 'own',
      laptop: 'own',
      rollback: 'own',
      build: 'own',
      migrations: null,
      runner: null,
      plan: 'rival',
      git: 'rival'
    },
    config: {
      format: 'own',
      types: 'own',
      agents: 'own',
      local: 'own',
      extend: null,
      terraform: 'rival'
    },
    compute: {
      nextjs: 'own',
      lb: 'own',
      lambda: null,
      kubernetes: 'rival'
    },
    security: {
      bastion: 'own',
      waf: 'own',
      cognito: 'own',
      roles: 'rival',
      soc2: 'rival'
    },
    running: {
      idle: 'own',
      natdefault: 'own',
      estimate: 'own',
      shell: 'own'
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
    'events'
  ],
  app: {
    own: STACKTAPE_CONFIG,
    parts: [
      { name: 'rvn-aws-network', price: '$5' },
      { name: 'rvn-ecs-cluster', price: '$5' },
      { name: 'rvn-ecs-web', price: '$30' },
      { name: 'rvn-ecs-worker', price: '$30' },
      { name: 'rvn-rds', price: '$5' },
      { name: 'rvn-elasticache', price: '$5' }
    ]
  },
  // Team with twelve modules. The AWS bill is the same as Stacktape's.
  cost: { fee: 135, extraAws: 0, notes: ['cli', 'solo', 'annual'] },
  rivalWins: ['terraform', 'replicas', 'soc2'],
  map: ['env', 'web', 'worker', 'lambda', 'cron', 'static', 's3', 'rds', 'cache'],
  faq: ['terraform', 'previews', 'cheaper', 'leave', 'data'],
  sources: {
    pricing: 'https://www.ravion.com/pricing',
    modules: 'https://www.ravion.com/docs/module-definitions/standard-library',
    state: 'https://www.ravion.com/docs/modules/stack',
    deploys: 'https://www.ravion.com/docs/modules/deploy',
    previews: 'https://www.ravion.com/docs/how-ravion-works',
    security: 'https://www.ravion.com/security',
    terraform: 'https://developer.hashicorp.com/terraform/tutorials/cli/apply',
    ...AWS_PRICES
  }
});
