import { describe, expect, it } from 'bun:test';
import type { WizardState } from './session';
import {
  canGenerateSecret,
  firstSentence,
  generateSecretValue,
  hasUsableValue,
  initialDraft,
  isShownValue,
  leftOutSecrets,
  localValueReason,
  planSecrets,
  secretsSummary,
  secretFailure,
  shortPath,
  startsOpen,
  valueSources,
  type SecretEntry
} from './secrets-model';

describe('which secrets the page may generate', () => {
  it.each([
    // Values the app owns.
    ['AUTH_SECRET', true],
    ['SESSION_SECRET', true],
    ['NEXTAUTH_SECRET', true],
    ['BETTER_AUTH_SECRET', true],
    ['JWT_SECRET', true],
    ['SECRET_KEY', true],
    ['SECRET_KEY_BASE', true],
    ['APP_KEY', true],
    ['ENCRYPTION_KEY', true],
    ['HONEYPOT_SECRET', true],
    ['INTERNAL_COMMAND_TOKEN', true],
    ['FIRST_SUPERUSER_PASSWORD', true],
    // Credentials another service issues.
    ['STRIPE_SECRET_KEY', false],
    ['STRIPE_WEBHOOK_SECRET', false],
    ['GITHUB_CLIENT_SECRET', false],
    ['GITHUB_TOKEN', false],
    ['RESEND_API_KEY', false],
    ['SENTRY_DSN', false],
    ['SMTP_PASSWORD', false],
    ['AWS_SECRET_ACCESS_KEY', false],
    ['OPENAI_API_KEY', false],
    ['DATABASE_PASSWORD', false],
    ['WEBHOOK_SECRET', false],
    ['CLIENT_SECRET', false],
    // Not keys at all.
    ['RMQ_URL', false],
    ['FIRST_SUPERUSER', false],
    ['SMTP_USER', false],
    ['API_TOKEN', false],
    ['LICENSE_KEY', false]
  ])('%s → %p', (variable, expected) => {
    expect(canGenerateSecret(variable)).toBe(expected);
  });
});

const counting = (bytes: Uint8Array) => bytes.map((_, index) => index * 7);

describe('generated values', () => {
  it('are 32 bytes of hex by default', () => {
    expect(generateSecretValue('AUTH_SECRET')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('take the shape the framework expects', () => {
    expect(generateSecretValue('APP_KEY', counting)).toMatch(/^base64:[A-Za-z0-9+/]{43}=$/);
    expect(generateSecretValue('SECRET_KEY_BASE')).toMatch(/^[0-9a-f]{128}$/);
    // A password someone may type, within what sign-up forms accept.
    expect(generateSecretValue('FIRST_SUPERUSER_PASSWORD')).toMatch(/^[A-HJ-NP-Za-km-z2-9]{24}$/);
  });

  it('differ every time', () => {
    expect(generateSecretValue('SESSION_SECRET')).not.toBe(generateSecretValue('SESSION_SECRET'));
  });
});

describe('firstSentence', () => {
  it.each([
    [
      'Your app needs a RabbitMQ broker, which Stacktape does not create. Use a hosted one.',
      'Your app needs a RabbitMQ broker, which Stacktape does not create.'
    ],
    [
      'compose.yml: init did not carry `external` of `networks.traefik-public`.',
      'compose.yml: init did not carry `external` of `networks.traefik-public`.'
    ],
    ['No full stop', 'No full stop']
  ])('%s', (text, expected) => {
    expect(firstSentence(text)).toBe(expected);
  });
});

const variable = (name: string, role: string, file?: string, line?: number) => ({
  name,
  role,
  required: true,
  evidence: file === undefined ? [] : [{ file, line, quote: name }]
});

const stateWith = (services: unknown[], gaps: Array<{ subject: string; message: string }> = []): WizardState =>
  ({
    phase: 'reviewing',
    projectName: 'demo',
    timeline: [],
    answers: {},
    facts: { services, dependencies: [], existingDeployments: [], decisions: [] },
    composition: {
      resources: {},
      provenance: {},
      gaps,
      unsetSettings: [],
      deployable: true
    }
  }) as unknown as WizardState;

describe('planSecrets', () => {
  it('groups by the resource that reads them, with the line that reads each, and the generable ones first', () => {
    const state = stateWith([
      {
        name: 'app',
        environmentVariables: [
          variable('POSTGRES_URL', 'infra-dependency', 'package.json', 29),
          variable('STRIPE_SECRET_KEY', 'third-party-secret', 'lib/payments/stripe.ts', 10),
          variable('AUTH_SECRET', 'third-party-secret', 'lib/auth/session.ts', 6)
        ]
      }
    ]);
    const plan = planSecrets(state, {
      app: {
        type: 'nextjs-web',
        properties: {
          environment: [
            { name: 'POSTGRES_URL', value: "$ResourceParam('db', 'connectionString')" },
            { name: 'STRIPE_SECRET_KEY', value: "$Secret('stripe_secret_key')" },
            { name: 'AUTH_SECRET', value: "$Secret('auth_secret')" }
          ]
        }
      }
    });
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.resourceName).toBe('app');
    expect(plan.entries.map((entry) => [entry.variable, entry.name, entry.canGenerate, entry.source?.file])).toEqual([
      ['AUTH_SECRET', 'auth_secret', true, 'lib/auth/session.ts'],
      ['STRIPE_SECRET_KEY', 'stripe_secret_key', false, 'lib/payments/stripe.ts']
    ]);
  });

  it('keeps settings from deployment files apart from secrets, and names what Stacktape sets itself', () => {
    const state = stateWith(
      [
        {
          name: 'backend',
          environmentVariables: [
            variable('SECRET_KEY', 'third-party-secret', 'compose.yml', 64),
            variable('DOMAIN', 'runtime-config', 'compose.yml', 60),
            variable('POSTGRES_PASSWORD', 'infra-dependency', 'compose.yml', 17)
          ]
        }
      ],
      [{ subject: 'backend.runtime-settings', message: 'These app settings have values in deployment files: DOMAIN.' }]
    );
    const plan = planSecrets(state, {
      backend: {
        type: 'web-service',
        properties: {
          environment: [
            { name: 'SECRET_KEY', value: "$Secret('secret_key')" },
            { name: 'DOMAIN', value: "$Secret('domain')" },
            { name: 'POSTGRES_PASSWORD', value: "$Secret('demo-mainDatabase.password')" }
          ]
        }
      },
      mainDatabase: {
        type: 'relational-database',
        properties: { credentials: { masterUserPassword: "$Secret('demo-mainDatabase.password')" } }
      }
    });
    expect(plan.groups.map((group) => [group.kind, group.from, group.entries.map((entry) => entry.variable)])).toEqual([
      ['secret', undefined, ['SECRET_KEY']],
      ['setting', 'compose.yml', ['DOMAIN']]
    ]);
    expect(plan.setByStacktape).toEqual(['POSTGRES_PASSWORD']);
    expect(plan.explainedGaps).toEqual(['backend.runtime-settings']);
  });

  it('says which outside service an address belongs to, and which secrets the code reads that the deploy does not need', () => {
    const gap = {
      subject: 'messageBroker',
      message:
        'Your app needs a RabbitMQ broker, which Stacktape does not create. Use a hosted one and give the app its URL through the rmq_url secret, which you create before deploying.'
    };
    const state = stateWith(
      [
        {
          name: 'go-clean-template',
          environmentVariables: [
            variable('RMQ_URL', 'infra-dependency', 'go.mod', 33),
            variable('SENTRY_AUTH_TOKEN', 'third-party-secret', 'react-router.config.ts', 17)
          ]
        }
      ],
      [gap]
    );
    const plan = planSecrets(state, {
      goCleanTemplate: {
        type: 'web-service',
        properties: { environment: [{ name: 'RMQ_URL', value: "$Secret('rmq_url')" }] }
      }
    });
    expect(plan.entries).toEqual([
      {
        name: 'rmq_url',
        variable: 'RMQ_URL',
        kind: 'outside',
        source: { file: 'go.mod', line: 33 },
        canGenerate: false,
        note: 'Your app needs a RabbitMQ broker, which Stacktape does not create.'
      }
    ]);
    expect(plan.explainedGaps).toEqual(['messageBroker']);
    expect(plan.notNeeded).toEqual(['SENTRY_AUTH_TOKEN']);
  });
});

describe('values from .env that should not reach AWS as they are', () => {
  it.each<[string, ReturnType<typeof localValueReason>]>([
    ['localhost', 'local'],
    ['http://localhost:5173', 'local'],
    ['http://localhost,http://localhost:5173,https://localhost', 'local'],
    ['postgres://127.0.0.1:5432/app', 'local'],
    ['0.0.0.0', 'local'],
    ['local', 'local'],
    ['changethis', 'example'],
    ['change-me', 'example'],
    ['your_api_key', 'example'],
    ['admin@example.com', 'example'],
    ['https://dashboard.example.com', 'example'],
    ['587', undefined],
    ['True', undefined],
    ['Full Stack FastAPI Project', undefined],
    ['full-stack-fastapi-project', undefined],
    ['production', undefined],
    ['https://api.acme.io', undefined],
    ['localization', undefined]
  ])('%s → %p', (value, expected) => {
    expect(localValueReason(value)).toBe(expected);
  });
});

const entry = (name: string, kind: SecretEntry['kind'], canGenerate = false): SecretEntry => ({
  name: name.toLowerCase(),
  variable: name,
  kind,
  canGenerate
});

const zeros = (bytes: Uint8Array) => bytes.fill(0);

describe('the one list of secrets', () => {
  const environment = {
    file: '.env',
    values: new Map([
      ['SECRET_KEY', 'changethis'],
      ['DOMAIN', 'localhost'],
      ['SENTRY_DSN', ''],
      ['STRIPE_SECRET_KEY', 'sk_test_123']
    ])
  };
  it('starts what the app owns with a random value, what .env sets with that value, and the rest empty', () => {
    expect(initialDraft(entry('SECRET_KEY', 'secret', true), environment, zeros)).toEqual({
      value: '0'.repeat(64),
      origin: 'random'
    });
    expect(initialDraft(entry('STRIPE_SECRET_KEY', 'secret'), environment)).toEqual({
      value: 'sk_test_123',
      origin: 'env'
    });
    expect(initialDraft(entry('SENTRY_DSN', 'secret'), environment)).toBeUndefined();
    expect(initialDraft(entry('SMTP_PASSWORD', 'secret'), undefined)).toBeUndefined();
  });

  it('sums up a secret named like something every object has', () => {
    const entries = [entry('constructor', 'secret')];
    const summary = secretsSummary({ entries, drafts: {}, inAws: new Set(), passwords: 0, environmentFile: undefined });
    expect(summary).toBe('1 to enter');
  });

  it('leads with the rows that need the customer: empty, or with a value that looks like one for this machine', () => {
    expect(startsOpen(undefined)).toBe(true);
    expect(startsOpen({ value: ' ', origin: 'env' })).toBe(true);
    expect(startsOpen({ value: 'http://localhost:8000', origin: 'env' })).toBe(true);
    expect(startsOpen({ value: 'sk_test_123', origin: 'env' })).toBe(false);
    expect(startsOpen({ value: 'x', origin: 'random' })).toBe(false);
  });

  it('deploys with any value except an address AWS cannot reach', () => {
    expect(hasUsableValue(entry('DOMAIN', 'setting'), { value: 'localhost', origin: 'env' })).toBe(true);
    expect(hasUsableValue(entry('RMQ_URL', 'outside'), { value: 'amqp://localhost', origin: 'env' })).toBe(false);
    expect(hasUsableValue(entry('RMQ_URL', 'outside'), { value: 'amqps://mq.acme.io', origin: 'typed' })).toBe(true);
    expect(hasUsableValue(entry('API_KEY', 'secret'), { value: '  ', origin: 'typed' })).toBe(false);
    expect(hasUsableValue(entry('API_KEY', 'secret'), undefined)).toBe(false);
  });

  it('shows what a person reads or types elsewhere, and hides keys', () => {
    expect(isShownValue(entry('FIRST_SUPERUSER_PASSWORD', 'secret'))).toBe(true);
    expect(isShownValue(entry('RMQ_URL', 'outside'))).toBe(true);
    expect(isShownValue(entry('STRIPE_SECRET_KEY', 'secret'))).toBe(false);
  });

  it('sums up where the values come from', () => {
    const rows = ['A', 'B', 'C', 'D'].map((name) => entry(name, 'secret'));
    expect(
      valueSources(
        rows,
        { a: { value: 'x', origin: 'random' }, b: { value: 'x', origin: 'env' }, c: { value: 'x', origin: 'typed' } },
        new Set(['d']),
        '.env.local'
      )
    ).toBe('1 random, 1 from .env.local, 1 entered and 1 already in AWS');
    expect(valueSources([rows[0]!], { a: { value: 'x', origin: 'random' } }, new Set(), undefined)).toBe('1 random');
  });

  it('keeps the file a value is read in short', () => {
    expect(shortPath('lib/stripe.ts', 3)).toBe('lib/stripe.ts:3');
    expect(shortPath('app/(dashboard)/settings/payments/stripe.ts', 14)).toBe('…/payments/stripe.ts:14');
  });

  it('tells an AWS refusal from any other failure', () => {
    expect(secretFailure('User: arn:aws:iam::1:user/dev is not authorized to perform: x').isPermission).toBe(true);
    expect(secretFailure('connect ETIMEDOUT')).toEqual({ text: 'connect ETIMEDOUT', isPermission: false });
  });

  it('says why a variable that was left out may not be needed', () => {
    const state = {
      dismissedSecrets: ['stripe_webhook_secret', 'api_key'],
      dismissedVariables: { stripe_webhook_secret: 'STRIPE_WEBHOOK_SECRET' },
      facts: {
        services: [{ environmentVariables: [{ name: 'STRIPE_WEBHOOK_SECRET', evidence: [{ file: 'a.ts', line: 1 }] }] }]
      }
    } as unknown as WizardState;
    expect(leftOutSecrets(state)).toEqual([
      {
        name: 'stripe_webhook_secret',
        variable: 'STRIPE_WEBHOOK_SECRET',
        reason: 'Only webhooks need this. You can add it once you set one up.'
      },
      { name: 'api_key', variable: 'API_KEY', reason: undefined }
    ]);
  });
});

describe('secretsSummary', () => {
  it('says what is left to enter first, then where the other values come from', () => {
    expect(
      secretsSummary({
        entries: [
          entry('stripe', 'secret'),
          entry('auth', 'secret'),
          entry('domain', 'secret'),
          entry('typed', 'secret'),
          entry('saved', 'secret')
        ],
        drafts: {
          auth: { value: 'a1', origin: 'random' },
          domain: { value: 'acme.io', origin: 'env' },
          typed: { value: 'x', origin: 'typed' }
        },
        inAws: new Set(['saved']),
        passwords: 1,
        environmentFile: '.env'
      })
    ).toBe('1 to enter · 1 entered · 2 generated · 1 from .env · 1 in AWS');
  });

  it('counts an address AWS cannot reach as still to enter', () => {
    expect(
      secretsSummary({
        entries: [entry('broker', 'outside')],
        drafts: { broker: { value: 'amqp://localhost:5672', origin: 'env' } },
        inAws: new Set(),
        passwords: 0,
        environmentFile: '.env'
      })
    ).toBe('1 to enter');
  });
});
