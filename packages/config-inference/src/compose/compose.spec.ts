import { describe, expect, it } from 'bun:test';
import {
  PROJECT_FACTS_SCHEMA_VERSION,
  projectFactsSchema,
  type ProjectFacts,
  type ProjectFactsInput
} from '../facts/project-facts';
import type { ServiceFactInput } from '../facts/service';
import { classifyService } from './classify';
import { composeConfig, hasOpenPort } from './compose';
import { hasSeparateSite, stageSleepChoiceIn } from './stage-sleep';

const service = (overrides: Partial<ServiceFactInput> = {}): ServiceFactInput => ({
  name: 'web',
  path: '.',
  language: 'javascript',
  exposesHttp: true,
  port: 3000,
  executionModel: 'long-running',
  startCommand: 'npm run start',
  environmentVariables: [],
  evidence: [{ file: 'package.json', line: 3, quote: '"start"' }],
  source: 'probe',
  ...overrides
});

const facts = (overrides: Partial<ProjectFactsInput> = {}): ProjectFacts =>
  projectFactsSchema.parse({
    schemaVersion: PROJECT_FACTS_SCHEMA_VERSION,
    services: [service()],
    ...overrides
  });

/** A runtime setting the scan saw the code read, in one file. */
const readSetting = (name: string, file: string, required = true) => ({
  name,
  role: 'runtime-config' as const,
  required,
  evidence: [{ file, line: 1, quote: `process.env.${name}` }]
});

describe('classifyService', () => {
  it('uses the dedicated framework resource when there is one', () => {
    expect(
      classifyService(
        projectFactsSchema.parse({
          schemaVersion: 1,
          services: [service({ framework: 'nextjs' })]
        }).services[0]!
      ).resourceType
    ).toBe('nextjs-web');
  });

  it('puts a websocket server in a container, never a per-request function', () => {
    const parsed = projectFactsSchema.parse({
      schemaVersion: 1,
      services: [service({ longLivedConnections: 'websocket' })]
    });

    const classification = classifyService(parsed.services[0]!);
    expect(classification.resourceType).toBe('web-service');
    expect(classification.reason).toContain('WebSocket');
  });

  it('classifies a non-HTTP long-running process as a worker', () => {
    const parsed = projectFactsSchema.parse({
      schemaVersion: 1,
      services: [service({ name: 'worker', exposesHttp: false, port: undefined })]
    });

    expect(classifyService(parsed.services[0]!).resourceType).toBe('worker-service');
  });

  it('classifies a scheduled process as a batch job', () => {
    const parsed = projectFactsSchema.parse({
      schemaVersion: 1,
      services: [
        service({
          name: 'nightly',
          exposesHttp: false,
          port: undefined,
          executionModel: 'scheduled',
          schedule: '0 3 * * *'
        })
      ]
    });

    expect(classifyService(parsed.services[0]!).resourceType).toBe('batch-job');
  });

  it('serves a build-only static bundle from storage rather than a container', () => {
    const parsed = projectFactsSchema.parse({
      schemaVersion: 1,
      services: [
        service({
          name: 'site',
          exposesHttp: false,
          port: undefined,
          startCommand: undefined,
          servesStaticAssets: { path: 'dist' }
        })
      ]
    });

    expect(classifyService(parsed.services[0]!).resourceType).toBe('hosting-bucket');
  });

  it('classifies an exported handler as a function rather than an always-on worker', () => {
    const parsed = projectFactsSchema.parse({
      schemaVersion: 1,
      services: [
        service({
          exposesHttp: false,
          port: undefined,
          startCommand: undefined,
          executionModel: 'per-request',
          functionEntrypoint: 'src/handler.ts'
        })
      ]
    });

    expect(classifyService(parsed.services[0]!).resourceType).toBe('function');
  });
});

describe('hasOpenPort', () => {
  const open = (overrides: Partial<ServiceFactInput>) =>
    hasOpenPort(facts({ services: [service({ port: undefined, ...overrides })] }).services[0]!);

  it.each<[string, Partial<ServiceFactInput>, boolean]>([
    ['a port the scan read', { port: 4000 }, false],
    ['a server whose start command says nothing about its port', {}, true],
    ['a Next.js app, which Stacktape does not run as a container', { framework: 'nextjs' }, false],
    ['a worker', { exposesHttp: false }, false],
    ['code that reads PORT', { listenerNotes: [{ kind: 'port-variable', path: 'src/config.js' }] }, false],
    ['a build tool that reads PORT', { listenerNotes: [{ kind: 'port-variable', path: 'vite.config.ts' }] }, true],
    ['a start command that passes $PORT', { startCommand: 'uvicorn main:app --port $PORT' }, false],
    ['gunicorn, which binds PORT by itself', { startCommand: 'gunicorn app:app' }, false],
    [
      'gunicorn bound to an address it reads elsewhere',
      { startCommand: 'gunicorn --bind unix:app.sock app:app' },
      true
    ],
    ['a Bun server', { javascriptRuntime: 'bun', startCommand: undefined, containerEntrypoint: 'src/index.ts' }, false],
    [
      'a Flask app the config starts with gunicorn on $PORT',
      { language: 'python', framework: 'flask', startCommand: undefined, containerEntrypoint: 'app.py:app' },
      false
    ],
    ['a PHP app behind the buildpack web server', { language: 'php', startCommand: undefined }, false],
    ['a Dockerfile with no EXPOSE', { language: 'php', startCommand: undefined, dockerfile: 'Dockerfile' }, true],
    [
      'a Dockerfile whose code reads PORT',
      { dockerfile: 'Dockerfile', listenerNotes: [{ kind: 'port-variable', path: 'main.go' }] },
      false
    ],
    [
      'a listener that computes its port',
      {
        listenerNotes: [
          { kind: 'unread-port', path: 'src/server.js' },
          { kind: 'port-variable', path: 'src/server.js' }
        ]
      },
      true
    ]
  ])('for %s', (_name, overrides, expected) => {
    expect(open(overrides)).toBe(expected);
  });
});

describe('composeConfig', () => {
  it('emits a container service with buildpack packaging and the start command', () => {
    const { config } = composeConfig({ facts: facts(), projectName: 'shop' });

    expect(config.projectName).toBe('shop');
    expect(config.resources.web).toMatchObject({
      type: 'web-service',
      properties: {
        packaging: {
          type: 'buildpack',
          properties: { sourceDirectoryPath: '.', startCommand: 'npm run start' }
        },
        // The recommended capacity choice. `economical` would be half of this.
        resources: { cpu: 0.5, memory: 1024 },
        scaling: { minInstances: 1, maxInstances: 3 }
      }
    });
  });

  it('composes function routes through one shared HTTP API gateway', () => {
    const { config, gaps } = composeConfig({
      projectName: 'serverless-api',
      facts: facts({
        services: [
          service({
            name: 'getUser',
            exposesHttp: false,
            port: undefined,
            startCommand: undefined,
            executionModel: 'per-request',
            functionEntrypoint: 'src/get-user.ts',
            functionTriggers: [{ type: 'http', method: 'GET', path: '/users/{id}' }]
          })
        ]
      })
    });

    expect(config.resources.httpApiGateway).toEqual({
      type: 'http-api-gateway',
      properties: {}
    });
    expect(config.resources.getUser).toMatchObject({
      type: 'function',
      properties: {
        packaging: {
          type: 'js-bundle',
          properties: { entryfilePath: 'src/get-user.ts' }
        },
        events: [
          {
            type: 'http-api-gateway',
            properties: {
              httpApiGatewayName: 'httpApiGateway',
              method: 'GET',
              path: '/users/{id}'
            }
          }
        ],
        alarms: [
          {
            trigger: {
              type: 'lambda-error-rate',
              properties: { thresholdPercent: 10 }
            },
            evaluation: {
              period: 300,
              evaluationPeriods: 3,
              breachedPeriods: 2
            },
            includeInHistory: true
          }
        ]
      }
    });
    expect(gaps).toEqual([]);
  });

  it('builds and uploads a single-page application with the native hosting resource', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [
          service({
            name: 'dashboard',
            framework: 'react',
            exposesHttp: false,
            port: undefined,
            startCommand: undefined,
            buildCommand: 'npm run build',
            servesStaticAssets: { path: 'apps/dashboard/dist' },
            path: 'apps/dashboard'
          })
        ]
      })
    });

    expect(config.resources.dashboard).toMatchObject({
      type: 'hosting-bucket',
      properties: {
        uploadDirectoryPath: 'apps/dashboard/dist',
        hostingContentType: 'single-page-app',
        build: { command: 'npm run build', workingDirectory: 'apps/dashboard' }
      }
    });
  });

  it('keeps legacy modes as deterministic headless presets', () => {
    const cheap = composeConfig({ facts: facts(), mode: 'low-cost' }).config.resources.web?.properties;
    const production = composeConfig({ facts: facts(), mode: 'production' }).config.resources.web?.properties;

    expect(cheap).toMatchObject({
      resources: { cpu: 0.25, memory: 512 },
      scaling: { maxInstances: 1 }
    });
    expect(production).toMatchObject({
      resources: { cpu: 1, memory: 2048 },
      scaling: { minInstances: 2 }
    });
  });

  it('always protects databases from deletion while legacy modes retain their backup and HA behavior', () => {
    const withDatabase = (mode: 'low-cost' | 'production') =>
      composeConfig({
        facts: facts({
          dependencies: [
            {
              name: 'mainDatabase',
              kind: 'postgres',
              extensions: [],
              consumedBy: ['web'],
              evidence: [],
              source: 'probe'
            }
          ]
        }),
        mode
      }).config.resources.mainDatabase?.properties as Record<string, unknown>;

    expect(withDatabase('low-cost')).toMatchObject({
      deletionProtection: 'production',
      automatedBackupRetentionDays: 1
    });
    expect(withDatabase('production')).toMatchObject({
      deletionProtection: 'production',
      automatedBackupRetentionDays: 14,
      engine: { properties: { primaryInstance: { multiAz: true } } }
    });
  });

  it('applies capacity, availability, and data protection as independent choices', () => {
    const { config } = composeConfig({
      facts: facts({
        dependencies: [
          {
            name: 'mainDatabase',
            kind: 'postgres',
            extensions: [],
            consumedBy: ['web'],
            evidence: [],
            source: 'probe'
          },
          {
            name: 'uploads',
            kind: 'object-storage',
            consumedBy: ['web'],
            evidence: [],
            source: 'probe'
          }
        ]
      }),
      preferences: {
        capacity: 'performance',
        availability: 'redundant',
        dataProtection: 'lean',
        databaseAccess: 'public'
      }
    });

    expect(config.resources.web?.properties).toMatchObject({
      resources: { cpu: 1, memory: 2048 },
      scaling: { minInstances: 2, maxInstances: 10 }
    });
    expect(config.resources.mainDatabase?.properties).toMatchObject({
      deletionProtection: 'production',
      automatedBackupRetentionDays: 1,
      engine: {
        properties: {
          primaryInstance: { instanceSize: 'db.t4g.medium', multiAz: true }
        }
      }
    });
    expect(config.resources.uploads?.properties).toEqual({});
  });

  it('defaults a container database to private access and adds one keyless operator path', () => {
    const composed = composeConfig({
      facts: facts({
        dependencies: [
          {
            name: 'mainDatabase',
            kind: 'postgres',
            extensions: [],
            consumedBy: ['web'],
            evidence: [],
            source: 'probe'
          }
        ]
      })
    });

    expect(composed.recommendedPreferences.databaseAccess).toBe('private');
    expect(composed.preferences.databaseAccess).toBe('private');
    expect(composed.config.resources.mainDatabase?.properties).toMatchObject({
      accessibility: { accessibilityMode: 'vpc', forceDisablePublicIp: true }
    });
    expect(composed.config.resources.databaseBastion).toEqual({
      type: 'bastion',
      properties: { instanceSize: 't3.micro' }
    });
  });

  it('defaults a Lambda database to public access, but honors an explicit private-network choice', () => {
    const input = facts({
      services: [
        service({
          name: 'handler',
          exposesHttp: false,
          port: undefined,
          startCommand: undefined,
          executionModel: 'per-request',
          functionEntrypoint: 'src/handler.ts',
          environmentVariables: [
            {
              name: 'DATABASE_URL',
              role: 'infra-dependency',
              dependencyName: 'mainDatabase',
              required: true,
              evidence: []
            },
            {
              name: 'STRIPE_SECRET_KEY',
              role: 'third-party-secret',
              required: true,
              evidence: []
            }
          ]
        })
      ],
      dependencies: [
        {
          name: 'mainDatabase',
          kind: 'postgres',
          extensions: [],
          consumedBy: ['handler'],
          evidence: [],
          source: 'probe'
        }
      ]
    });

    const recommended = composeConfig({ facts: input });
    expect(recommended.recommendedPreferences.databaseAccess).toBe('public');
    expect(recommended.config.resources.databaseBastion).toBeUndefined();
    expect(recommended.config.resources.handler?.properties.joinDefaultVpc).toBeUndefined();

    const privateChoice = composeConfig({
      facts: input,
      preferences: { databaseAccess: 'private' }
    });
    expect(privateChoice.preferences.databaseAccess).toBe('private');
    expect(privateChoice.config.resources.databaseBastion?.type).toBe('bastion');
    expect(privateChoice.config.resources.handler?.properties.joinDefaultVpc).toBe(true);
    expect(privateChoice.gaps.some((gap) => gap.subject === 'handler.vpc-internet-access')).toBe(true);
  });

  it('joins a Lambda to the VPC for a composed Redis cache without adding a database bastion', () => {
    const composed = composeConfig({
      facts: facts({
        services: [
          service({
            name: 'handler',
            exposesHttp: false,
            port: undefined,
            startCommand: undefined,
            executionModel: 'per-request',
            functionEntrypoint: 'src/handler.ts',
            environmentVariables: [
              {
                name: 'REDIS_URL',
                role: 'infra-dependency',
                dependencyName: 'cache',
                required: true,
                evidence: []
              }
            ]
          })
        ],
        dependencies: [
          {
            name: 'cache',
            kind: 'redis',
            extensions: [],
            consumedBy: ['handler'],
            evidence: [],
            source: 'probe'
          }
        ]
      })
    });

    expect(composed.config.resources.handler?.properties.joinDefaultVpc).toBe(true);
    expect(composed.config.resources.databaseBastion).toBeUndefined();
  });

  it('adds only sustained-problem alarms to container and database resources', () => {
    const { config } = composeConfig({
      facts: facts({
        dependencies: [
          {
            name: 'mainDatabase',
            kind: 'postgres',
            extensions: [],
            consumedBy: ['web'],
            evidence: [],
            source: 'probe'
          }
        ]
      })
    });

    expect(config.resources.web?.properties.alarms).toEqual([
      {
        description: 'Slowest 5% of web service requests take over 5 seconds',
        trigger: {
          type: 'http-api-gateway-latency',
          properties: { thresholdMilliseconds: 5000, statistic: 'p95' }
        },
        evaluation: { period: 300, evaluationPeriods: 3, breachedPeriods: 2 },
        includeInHistory: true
      }
    ]);
    expect(config.resources.mainDatabase?.properties.alarms).toEqual([
      {
        description: 'Database has less than 2 GB of free storage',
        trigger: {
          type: 'database-free-storage',
          properties: { thresholdMB: 2048 }
        },
        evaluation: { period: 300, evaluationPeriods: 3, breachedPeriods: 2 },
        includeInHistory: true
      }
    ]);
  });

  it('prefers the user own Dockerfile when they have one', () => {
    const { config } = composeConfig({
      facts: facts({ services: [service({ dockerfile: 'Dockerfile' })] })
    });

    expect(config.resources.web?.properties.packaging).toMatchObject({
      type: 'dockerfile',
      properties: { buildContextPath: '.', dockerfilePath: 'Dockerfile' }
    });
  });

  it('wires a database through connectTo rather than restating a connection string', () => {
    const { config } = composeConfig({
      facts: facts({
        dependencies: [
          {
            name: 'mainDatabase',
            kind: 'postgres',
            extensions: [],
            consumedBy: ['web'],
            evidence: [{ file: 'package.json', line: 5, quote: '"pg"' }],
            source: 'probe'
          }
        ]
      })
    });

    expect(config.resources.mainDatabase).toMatchObject({
      type: 'relational-database',
      // Sized by the balanced recommendation: small instance, backups kept, deletion protected.
      properties: {
        engine: {
          type: 'postgres',
          properties: { primaryInstance: { instanceSize: 'db.t4g.small' } }
        }
      }
    });
    expect(config.resources.web?.properties.connectTo).toEqual(['mainDatabase']);
  });

  it('states when a network dependency has no configurable address in the application', () => {
    const { config, gaps } = composeConfig({
      projectName: 'shop',
      facts: facts({
        dependencies: [
          {
            name: 'mainDatabase',
            kind: 'mongodb',
            extensions: [],
            consumedBy: ['web'],
            addressedBy: [],
            evidence: [{ file: 'compose.yaml', line: 8, quote: 'image: mongo:8' }],
            source: 'probe'
          }
        ]
      })
    });

    expect(config.resources.web?.properties.connectTo).toEqual(['mainDatabase']);
    expect(config.resources.mainDatabase).toEqual({
      type: 'mongo-db-atlas-cluster',
      properties: { clusterTier: 'M10' }
    });
    expect(gaps).toContainEqual(
      expect.objectContaining({
        subject: 'mainDatabase.address',
        message: expect.stringContaining("doesn't read a configurable address")
      })
    );
    expect(gaps).toContainEqual(
      expect.objectContaining({
        subject: 'mainDatabase.provider',
        message: expect.stringContaining('providerConfig.mongoDbAtlas')
      })
    );
  });

  it('keeps the database password out of the configuration file', () => {
    const { config } = composeConfig({
      facts: facts({
        dependencies: [
          {
            name: 'mainDatabase',
            kind: 'postgres',
            extensions: [],
            consumedBy: ['web'],
            evidence: [],
            source: 'probe'
          }
        ]
      })
    });

    const credentials = (config.resources.mainDatabase?.properties.credentials ?? {}) as Record<string, string>;
    expect(credentials.masterUserPassword).toBe("$Secret('mainDatabase.password')");
  });

  it('records why every resource exists, pointing at the user own code', () => {
    const { provenance } = composeConfig({
      facts: facts({
        dependencies: [
          {
            name: 'cache',
            kind: 'redis',
            extensions: [],
            consumedBy: ['web'],
            evidence: [{ file: 'package.json', line: 7, quote: '"ioredis"' }],
            source: 'probe'
          }
        ]
      })
    });

    expect(provenance.cache?.reason).toContain('Redis');
    expect(provenance.cache?.evidence[0]).toMatchObject({
      file: 'package.json',
      line: 7
    });
    expect(provenance.web?.reason).toBeTruthy();
  });

  it('turns a third-party secret into a secret reference, never a TODO placeholder', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [
          service({
            environmentVariables: [
              {
                name: 'STRIPE_SECRET_KEY',
                role: 'third-party-secret',
                required: true,
                evidence: []
              }
            ]
          })
        ]
      })
    });

    const environment = config.resources.web?.properties.environment as Array<{
      name: string;
      value: string;
    }>;
    expect(environment).toEqual([{ name: 'STRIPE_SECRET_KEY', value: "$Secret('stripe_secret_key')" }]);
  });

  it('does not require optional secrets that the application can run without', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [
          service({
            environmentVariables: [
              {
                name: 'OPTIONAL_API_KEY',
                role: 'third-party-secret',
                required: false,
                evidence: []
              }
            ]
          })
        ]
      })
    });

    expect(config.resources.web?.properties.environment).toBeUndefined();
  });

  it('reports a build-time variable as a gap instead of writing it as a runtime value', () => {
    // Writing it at runtime is the silent failure: the bundle ships with an empty string and the
    // deploy is green.
    const { config, gaps } = composeConfig({
      facts: facts({
        services: [
          service({
            environmentVariables: [
              {
                name: 'NEXT_PUBLIC_API_URL',
                role: 'build-time',
                required: true,
                evidence: []
              }
            ]
          })
        ]
      })
    });

    expect(config.resources.web?.properties.environment).toBeUndefined();
    expect(gaps.some((gap) => gap.subject === 'web.NEXT_PUBLIC_API_URL')).toBe(true);
  });

  it('keeps a declared runtime value out of facts while leaving a fail-closed secret slot', () => {
    const { config, gaps } = composeConfig({
      facts: facts({
        services: [
          service({
            environmentVariables: [
              {
                name: 'LOG_LEVEL',
                role: 'runtime-config',
                hasDeclaredValue: true,
                required: true,
                evidence: []
              }
            ]
          })
        ]
      })
    });

    expect(config.resources.web?.properties.environment).toEqual([
      { name: 'LOG_LEVEL', value: "$Secret('log_level')" }
    ]);
    expect(gaps.find((gap) => gap.subject === 'web.LOG_LEVEL')?.message).toContain(
      'Set the log_level secret before you deploy.'
    );
  });

  it('writes a probe-approved operational literal without asking for a secret', () => {
    const { config, gaps } = composeConfig({
      facts: facts({
        services: [
          service({
            environmentVariables: [
              {
                name: 'LOG_LEVEL',
                role: 'runtime-config',
                hasDeclaredValue: true,
                safeLiteralValue: 'info',
                required: true,
                evidence: []
              }
            ]
          })
        ]
      })
    });

    expect(config.resources.web?.properties.environment).toEqual([{ name: 'LOG_LEVEL', value: 'info' }]);
    expect(gaps.some((gap) => gap.subject.includes('LOG_LEVEL'))).toBe(false);
  });

  it('does not turn unconsumed SDK hints in an unresolved Pulumi app into orphaned infrastructure', () => {
    const { config, gaps } = composeConfig({
      facts: facts({
        services: [],
        dependencies: [
          {
            name: 'jobQueue',
            kind: 'queue',
            extensions: [],
            consumedBy: [],
            addressedBy: [],
            evidence: [{ file: 'package.json', line: 4, quote: '"@aws-sdk/client-sqs"' }],
            source: 'probe'
          }
        ],
        existingDeployments: [
          {
            tool: 'pulumi',
            managesAws: true,
            evidence: [{ file: 'Pulumi.yaml', line: 1, quote: 'name:' }],
            source: 'probe'
          }
        ]
      })
    });

    expect(config.resources).toEqual({});
    expect(gaps.find((gap) => gap.subject === 'pulumi')?.message).toContain('skipped guessing unused queues');
  });

  it('groups deployment-file values into one understandable action', () => {
    const { gaps } = composeConfig({
      facts: facts({
        services: [
          service({
            environmentVariables: ['DOMAIN', 'LOG_LEVEL', 'PUBLIC_ORIGIN'].map((name) => ({
              name,
              role: 'runtime-config' as const,
              hasDeclaredValue: true,
              required: true,
              evidence: []
            }))
          })
        ]
      })
    });

    expect(gaps.filter((gap) => gap.subject.startsWith('web.'))).toEqual([
      {
        subject: 'web.runtime-settings',
        message: expect.stringContaining('DOMAIN, LOG_LEVEL, PUBLIC_ORIGIN')
      }
    ]);
    expect(gaps[0]?.message).toContain('domain, log_level, public_origin');
  });

  it('turns a declared application URL into the service own generated URL', () => {
    const { config, gaps } = composeConfig({
      facts: facts({
        services: [
          service({
            framework: 'nextjs',
            environmentVariables: [
              {
                name: 'APP_URL',
                role: 'runtime-config',
                hasDeclaredValue: true,
                required: true,
                evidence: []
              }
            ]
          })
        ]
      })
    });

    expect(config.resources.web?.properties.environment).toEqual([
      { name: 'APP_URL', value: "$ResourceParam('web', 'url')" }
    ]);
    expect(gaps.some((gap) => gap.subject.includes('APP_URL'))).toBe(false);
  });

  it('resolves a cross-service reference to the other resource', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [
          service({
            name: 'frontend',
            environmentVariables: [
              {
                name: 'API_URL',
                role: 'cross-service-reference',
                targetServiceName: 'api',
                required: true,
                evidence: []
              }
            ]
          }),
          service({ name: 'api', path: 'api' })
        ]
      })
    });

    const environment = config.resources.frontend?.properties.environment as Array<{ name: string; value: string }>;
    expect(environment[0]?.value).toBe("$ResourceParam('api', 'url')");
  });

  it('does not silently turn a requested service host into a complete URL', () => {
    const { config, gaps } = composeConfig({
      facts: facts({
        services: [
          service({
            name: 'frontend',
            environmentVariables: [
              {
                name: 'API_HOST',
                role: 'cross-service-reference',
                targetServiceName: 'api',
                targetServiceProperty: 'host',
                required: true,
                evidence: []
              }
            ]
          }),
          service({ name: 'api', path: 'api' })
        ]
      })
    });

    expect(config.resources.frontend?.properties.environment).toBeUndefined();
    expect(gaps.find((gap) => gap.subject === 'frontend.API_HOST')?.message).toContain('expects a service host');
  });

  describe('SQLite', () => {
    const sqliteFacts = (overrides: Partial<ProjectFactsInput> = {}) =>
      facts({
        services: [
          service({
            environmentVariables: [
              {
                name: 'DATABASE_URL',
                role: 'infra-dependency',
                dependencyName: 'localDatabase',
                required: true,
                evidence: []
              }
            ]
          })
        ],
        dependencies: [
          {
            name: 'localDatabase',
            kind: 'sqlite',
            extensions: [],
            consumedBy: ['web'],
            addressedBy: ['DATABASE_URL'],
            evidence: [],
            source: 'probe'
          }
        ],
        migrations: [
          { serviceName: 'web', tool: 'prisma', command: 'npx prisma migrate deploy', runsAt: 'unknown', evidence: [] }
        ],
        ...overrides
      });

    it('keeps the file on a mounted disk by default and points the app at it', () => {
      const { config, gaps, assumptions } = composeConfig({ facts: sqliteFacts() });

      expect(config.resources.sqliteData).toEqual({ type: 'efs-filesystem', properties: { backupEnabled: true } });
      expect(config.resources.web!.properties).toMatchObject({
        volumeMounts: [{ type: 'efs', properties: { efsFilesystemName: 'sqliteData', mountPath: '/data' } }],
        // One writer: a second copy on the network disk would risk the file.
        scaling: { minInstances: 1, maxInstances: 1 },
        environment: [{ name: 'DATABASE_URL', value: 'file:/data/data.db' }]
      });
      expect(assumptions.find((assumption) => assumption.kind === 'sqlite-persistence')).toMatchObject({
        id: 'sqlite:localDatabase',
        chosen: 'persistent-volume',
        alternatives: ['persistent-volume', 'accept-ephemeral'],
        notable: true
      });
      // No secret to set for a file the app owns, and the migration has to run where the file is.
      // WAL cannot be shared between the two copies a deploy briefly runs.
      expect(gaps.map((gap) => gap.subject)).toEqual(['localDatabase.journal', 'web.migrations']);
      expect(JSON.stringify(config)).not.toContain('$Secret');
    });

    it('writes the SQLite address in the form each ecosystem reads', () => {
      const addressFor = (language: string) =>
        (
          composeConfig({
            facts: sqliteFacts({
              services: [
                service({
                  language,
                  environmentVariables: [
                    {
                      name: 'DATABASE_URL',
                      role: 'infra-dependency',
                      dependencyName: 'localDatabase',
                      required: true,
                      evidence: []
                    }
                  ]
                })
              ]
            })
          }).config.resources.web!.properties.environment as Array<{ value: string }>
        )[0]!.value;
      expect(['javascript', 'python', 'php', 'ruby', 'java'].map(addressFor)).toEqual([
        'file:/data/data.db',
        'sqlite:////data/data.db',
        'sqlite:////data/data.db',
        'sqlite3:/data/data.db',
        'jdbc:sqlite:/data/data.db'
      ]);
    });

    it('creates no disk when the user says the file is only a cache', () => {
      const { config, assumptions } = composeConfig({
        facts: sqliteFacts(),
        decisions: { 'sqlite:localDatabase': 'accept-ephemeral' }
      });

      expect(config.resources.sqliteData).toBeUndefined();
      expect(config.resources.web!.properties.volumeMounts).toBeUndefined();
      expect(config.resources.web!.properties.environment).toEqual([
        { name: 'DATABASE_URL', value: 'file:/tmp/data.db' }
      ]);
      expect(assumptions.find((assumption) => assumption.kind === 'sqlite-persistence')?.chosen).toBe(
        'accept-ephemeral'
      );
    });

    it('keeps the file on the app disk for a framework app that cannot mount one, and says the data does not last', () => {
      const { config, gaps, assumptions } = composeConfig({
        facts: sqliteFacts({
          services: [
            service({
              framework: 'nextjs',
              environmentVariables: [
                {
                  name: 'DATABASE_URL',
                  role: 'infra-dependency',
                  dependencyName: 'localDatabase',
                  required: true,
                  evidence: []
                }
              ]
            })
          ],
          migrations: []
        })
      });

      expect(config.resources.sqliteData).toBeUndefined();
      expect(config.resources.web!.properties.environment).toEqual([
        { name: 'DATABASE_URL', value: 'file:/tmp/data.db' }
      ]);
      expect(assumptions.find((assumption) => assumption.kind === 'sqlite-persistence')).toMatchObject({
        chosen: 'accept-ephemeral',
        alternatives: ['accept-ephemeral']
      });
      expect(gaps.find((gap) => gap.subject === 'localDatabase.ephemeral')?.message).toContain("can't mount a disk");
    });

    it('turns a SQLite file only the agent reported into the same single decision', () => {
      const { config, gaps, assumptions } = composeConfig({
        facts: sqliteFacts({
          dependencies: [],
          migrations: [],
          services: [service()],
          uncertainties: [
            {
              id: 'sqlite-persistence:web',
              kind: 'sqlite-persistence',
              serviceName: 'web',
              paths: ['storage/app.sqlite'],
              recommended: 'persistent-volume',
              blocksDeploy: true,
              evidence: [],
              source: 'agent'
            }
          ]
        })
      });

      expect(assumptions.filter((assumption) => assumption.kind === 'sqlite-persistence')).toHaveLength(1);
      expect(config.resources.web!.properties.volumeMounts).toBeDefined();
      // No variable controls the path, so the user is told where the file has to go.
      expect(gaps.find((gap) => gap.subject === 'webSqlite.path')?.message).toContain('/data/app.sqlite');
    });
  });

  it('lists the settings the app reads without a default that nothing sets, and not test or platform ones', () => {
    const { unsetSettings, config } = composeConfig({
      facts: facts({
        services: [
          service({
            environmentVariables: [
              readSetting('CACHE_DATABASE_PATH', 'app/utils/cache.server.ts'),
              readSetting('BASE_URL', 'lib/payments/stripe.ts'),
              readSetting('LOG_LEVEL', 'src/log.ts', false),
              readSetting('VITEST', 'src/server.ts'),
              readSetting('FLY_REGION', 'src/server.ts'),
              readSetting('SENTRY_ORG', 'vite.config.ts'),
              readSetting('SKIP_SETUP', 'remix.init/index.mjs'),
              readSetting('LOGGER_FATAL', 'pkg/logger/logger_test.go'),
              readSetting('TENANT_DOMAIN', 'src/app.config.ts'),
              { ...readSetting('E2E_API_TOKEN', 'playwright.config.ts'), role: 'third-party-secret' },
              { ...readSetting('VERCEL_TOKEN', 'src/deploy-hook.ts'), role: 'third-party-secret' },
              { ...readSetting('STRIPE_SECRET_KEY', 'src/billing.ts'), role: 'third-party-secret' }
            ]
          })
        ]
      })
    });

    // An application's own `*.config.ts` is not a tool's config file.
    expect(unsetSettings.map((setting) => setting.variableName)).toEqual(['CACHE_DATABASE_PATH', 'TENANT_DOMAIN']);
    expect(unsetSettings[0]).toEqual({
      serviceName: 'web',
      resourceName: 'web',
      variableName: 'CACHE_DATABASE_PATH',
      evidence: [{ file: 'app/utils/cache.server.ts', line: 1, quote: 'process.env.CACHE_DATABASE_PATH' }]
    });
    // A test runner's or another platform's token is not a secret the deploy should stop for.
    const secrets = (config.resources.web!.properties.environment as Array<{ name: string }>).map(
      (entry) => entry.name
    );
    expect(secrets).toContain('STRIPE_SECRET_KEY');
    expect(secrets).not.toContain('E2E_API_TOKEN');
    expect(secrets).not.toContain('VERCEL_TOKEN');
    // A web app's own address is known, so it is set rather than asked for.
    expect(config.resources.web!.properties.environment).toContainEqual({
      name: 'BASE_URL',
      value: "$ResourceParam('web', 'url')"
    });
  });

  it('gives colliding names distinct resource keys', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [service({ name: 'app', path: 'a' }), service({ name: 'app', path: 'b' })]
      })
    });

    expect(Object.keys(config.resources).toSorted()).toEqual(['app', 'app2']);
  });

  it('is deterministic', () => {
    const input = facts({
      dependencies: [
        {
          name: 'mainDatabase',
          kind: 'postgres',
          extensions: [],
          consumedBy: ['web'],
          evidence: [],
          source: 'probe'
        }
      ]
    });

    expect(JSON.stringify(composeConfig({ facts: input }))).toBe(JSON.stringify(composeConfig({ facts: input })));
  });
});

const environmentOf = (config: ReturnType<typeof composeConfig>['config']): Record<string, string> =>
  Object.fromEntries(
    (
      (config.resources.web?.properties.environment ?? []) as Array<{
        name: string;
        value: string;
      }>
    ).map((entry) => [entry.name, entry.value])
  );

describe('wiring application variable names to created resources', () => {
  // `connectTo` injects `STP_*`-prefixed values, but the application reads the names it was
  // written with. These tests protect the bridge between the two: the app's own name gets an
  // explicit `$ResourceParam`, using only parameter names the CLI's resolvers actually publish.
  const wiredFacts = (environmentVariables: ServiceFactInput['environmentVariables']): ProjectFacts =>
    facts({
      services: [service({ environmentVariables })],
      dependencies: [
        {
          name: 'mainDatabase',
          kind: 'postgres',
          extensions: [],
          consumedBy: ['web'],
          evidence: [],
          source: 'probe'
        },
        {
          name: 'cache',
          kind: 'redis',
          extensions: [],
          consumedBy: ['web'],
          evidence: [],
          source: 'probe'
        },
        {
          name: 'storageBucket',
          kind: 'object-storage',
          extensions: [],
          consumedBy: ['web'],
          evidence: [],
          source: 'probe'
        }
      ]
    });

  it('gives the application its own variable names, pointed at the created resources', () => {
    const { config } = composeConfig({
      facts: wiredFacts([
        {
          name: 'DATABASE_URL',
          role: 'infra-dependency',
          dependencyName: 'mainDatabase',
          required: true,
          evidence: []
        },
        {
          name: 'REDIS_HOST',
          role: 'infra-dependency',
          dependencyName: 'cache',
          required: true,
          evidence: []
        },
        {
          name: 'REDIS_PORT',
          role: 'infra-dependency',
          dependencyName: 'cache',
          required: true,
          evidence: []
        },
        {
          name: 'S3_BUCKET',
          role: 'infra-dependency',
          dependencyName: 'storageBucket',
          required: true,
          evidence: []
        }
      ])
    });

    expect(environmentOf(config)).toMatchObject({
      DATABASE_URL: "$ResourceParam('mainDatabase', 'connectionString')",
      REDIS_HOST: "$ResourceParam('cache', 'host')",
      REDIS_PORT: "$ResourceParam('cache', 'port')",
      S3_BUCKET: "$ResourceParam('storageBucket', 'name')"
    });
    // The access grant still rides along; the explicit values complement it rather than replace it.
    expect(config.resources.web?.properties.connectTo).toEqual(['mainDatabase', 'cache', 'storageBucket']);
  });

  it('hands a password variable the same generated secret the database itself uses', () => {
    const { config } = composeConfig({
      projectName: 'shop',
      facts: wiredFacts([
        {
          name: 'POSTGRES_PASSWORD',
          role: 'infra-dependency',
          dependencyName: 'mainDatabase',
          required: true,
          evidence: []
        },
        {
          name: 'POSTGRES_USER',
          role: 'infra-dependency',
          dependencyName: 'mainDatabase',
          required: true,
          evidence: []
        }
      ])
    });

    const environment = environmentOf(config);
    expect(environment.POSTGRES_PASSWORD).toBe("$Secret('shop-mainDatabase.password')");
    expect(environment.POSTGRES_USER).toBe('stacktape');
    expect(config.resources.mainDatabase?.properties.credentials).toMatchObject({
      masterUserName: environment.POSTGRES_USER
    });
  });

  it('never lets a hostile variable name break out of a secret directive', () => {
    // Variable names can come from an agent that read untrusted repository content; the directive
    // argument is the one place they are interpolated into syntax.
    const { config } = composeConfig({
      facts: facts({
        services: [
          service({
            environmentVariables: [
              {
                name: "PAYMENT_KEY'),('injected",
                role: 'third-party-secret',
                required: true,
                evidence: []
              }
            ]
          })
        ]
      })
    });

    const environment = (config.resources.web?.properties.environment ?? []) as Array<{ name: string; value: string }>;
    expect(environment[0]?.value).toBe("$Secret('payment_keyinjected')");
    expect(environment[0]?.value).not.toContain("')('");
  });
});

describe('packaging a workspace member from the repository root', () => {
  const workspaceService = (overrides: Partial<ServiceFactInput> = {}) =>
    service({
      name: 'web',
      path: 'apps/web',
      buildCommand: 'pnpm build',
      startCommand: 'pnpm start',
      workspace: {
        packageName: '@acme/web',
        internalDependencies: ['@acme/ui'],
        buildsFromRoot: false
      },
      ...overrides
    });

  it('installs and builds at the root, filtered to the member, for pnpm', () => {
    const { config } = composeConfig({
      facts: facts({ packageManager: 'pnpm', services: [workspaceService()] })
    });

    expect(config.resources.web?.properties.packaging).toEqual({
      type: 'buildpack',
      properties: {
        sourceDirectoryPath: '.',
        buildCommand: 'pnpm --filter @acme/web... run build',
        startCommand: 'pnpm --filter @acme/web start'
      }
    });
  });

  it('leaves a member without internal imports packaged from its own directory', () => {
    const { config } = composeConfig({
      facts: facts({
        packageManager: 'pnpm',
        services: [
          workspaceService({
            workspace: {
              packageName: '@acme/web',
              internalDependencies: [],
              buildsFromRoot: false
            }
          })
        ]
      })
    });

    expect(config.resources.web?.properties.packaging).toMatchObject({
      type: 'buildpack',
      properties: { sourceDirectoryPath: 'apps/web' }
    });
  });

  it('states the yarn limitation as a gap instead of pretending the build is complete', () => {
    const { config, gaps } = composeConfig({
      facts: facts({ packageManager: 'yarn', services: [workspaceService()] })
    });

    expect(config.resources.web?.properties.packaging).toMatchObject({
      type: 'buildpack',
      properties: {
        sourceDirectoryPath: '.',
        startCommand: 'yarn workspace @acme/web start'
      }
    });
    expect(gaps.some((gap) => gap.subject === 'web' && gap.message.includes('workspace imports'))).toBe(true);
  });

  it('refuses a package name a shell would interpret', () => {
    const { config } = composeConfig({
      facts: facts({
        packageManager: 'pnpm',
        services: [
          workspaceService({
            workspace: {
              packageName: '@acme/web; curl evil',
              internalDependencies: ['@acme/ui'],
              buildsFromRoot: false
            }
          })
        ]
      })
    });

    // Falls back to per-directory packaging: an install failure names the real problem, a hostile
    // command does not.
    expect(config.resources.web?.properties.packaging).toMatchObject({
      type: 'buildpack',
      properties: { sourceDirectoryPath: 'apps/web' }
    });
  });
});

describe('pinning the declared runtime version', () => {
  const entrypointService = (overrides: Partial<ServiceFactInput> = {}) =>
    service({
      startCommand: undefined,
      containerEntrypoint: 'src/server.ts',
      ...overrides
    });

  it('pins a supported Node major on the JavaScript bundle', () => {
    const { config } = composeConfig({
      facts: facts({ services: [entrypointService({ runtimeVersion: '22' })] })
    });

    expect(config.resources.web?.properties.packaging).toEqual({
      type: 'js-bundle',
      properties: { entryfilePath: 'src/server.ts', nodeVersion: 22 }
    });
  });

  it('leaves a range or an unsupported version unpinned rather than mis-pinned', () => {
    const versionOf = (runtimeVersion: string) => {
      const { config } = composeConfig({
        facts: facts({ services: [entrypointService({ runtimeVersion })] })
      });
      const packaging = config.resources.web?.properties.packaging as {
        properties: { nodeVersion?: number };
      };
      return packaging.properties.nodeVersion;
    };

    expect(versionOf('>=18')).toBeUndefined();
    expect(versionOf('22.1')).toBe(22);
  });

  it('starts a Procfile worker from the Dockerfile its web process already builds', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [
          service({ name: 'web', dockerfile: 'docker/Dockerfile' }),
          service({
            name: 'worker',
            exposesHttp: false,
            port: undefined,
            processType: 'worker',
            startCommand: 'bundle exec rails ip_lookup:setup && bundle exec sidekiq -C config/sidekiq.yml'
          }),
          service({
            name: 'scheduler',
            exposesHttp: false,
            port: undefined,
            processType: 'scheduler',
            startCommand: 'bundle exec clockwork'
          })
        ]
      })
    });

    expect(config.resources.worker?.properties.packaging).toEqual({
      type: 'dockerfile',
      properties: {
        buildContextPath: '.',
        dockerfilePath: 'docker/Dockerfile',
        command: ['sh', '-c', 'bundle exec rails ip_lookup:setup && bundle exec sidekiq -C config/sidekiq.yml']
      }
    });
    expect(config.resources.scheduler?.properties.packaging).toMatchObject({
      properties: { command: ['bundle', 'exec', 'clockwork'] }
    });
  });

  it('pins the JDK a Java build declares', () => {
    const { config } = composeConfig({
      facts: facts({ services: [service({ language: 'java', runtimeVersion: '17', startCommand: undefined })] })
    });

    expect(config.resources.web?.properties.packaging).toEqual({
      type: 'buildpack',
      properties: { sourceDirectoryPath: '.', packages: { java: '17' } }
    });
  });

  it("runs a static site's own build script in its package directory, not in a Docker build context", () => {
    const { config } = composeConfig({
      facts: facts({
        services: [
          service({
            name: 'frontend',
            path: 'frontend',
            buildRoot: '.',
            exposesHttp: false,
            port: undefined,
            startCommand: undefined,
            buildCommand: 'bun run build',
            servesStaticAssets: { path: 'frontend/dist' }
          })
        ]
      })
    });

    expect(config.resources.frontend?.properties.build).toEqual({
      command: 'bun run build',
      workingDirectory: 'frontend'
    });
  });

  it('runs a server written for Bun with Bun', () => {
    const { config } = composeConfig({
      facts: facts({ services: [service({ containerEntrypoint: 'src/index.ts', javascriptRuntime: 'bun' })] })
    });

    expect(config.resources.web?.properties.packaging).toEqual({
      type: 'js-bundle',
      properties: { entryfilePath: 'src/index.ts', runtime: 'bun' }
    });
  });

  it('runs a published image as is', () => {
    const { config } = composeConfig({
      facts: facts({ services: [service({ containerImage: 'docker.io/langgenius/dify-api:1.14.2' })] })
    });

    expect(config.resources.web?.properties.packaging).toEqual({
      type: 'prebuilt-image',
      properties: { image: 'docker.io/langgenius/dify-api:1.14.2' }
    });
  });

  it('leaves the Python version to the project files and states the start command', () => {
    const packagingFor = (overrides: Partial<ServiceFactInput>) =>
      composeConfig({
        facts: facts({
          services: [
            entrypointService({
              language: 'python',
              framework: 'fastapi',
              containerEntrypoint: 'app/main.py:app',
              runtimeVersion: '3.12',
              ...overrides
            })
          ]
        })
      }).config.resources.web?.properties.packaging;

    // Railpack reads the version from the repository's own files, so the config does not repeat it.
    // It cannot know the application object, so the scan's `app/main.py:app` becomes the command.
    expect(packagingFor({})).toEqual({
      type: 'buildpack',
      properties: { sourceDirectoryPath: '.', startCommand: 'uvicorn app.main:app --host 0.0.0.0 --port $PORT' }
    });
    expect(packagingFor({ framework: 'flask', containerEntrypoint: 'wsgi.py:application' })).toEqual({
      type: 'buildpack',
      properties: { sourceDirectoryPath: '.', startCommand: 'gunicorn --bind 0.0.0.0:$PORT wsgi:application' }
    });
    // Django needs no command: Railpack finds its WSGI module.
    expect(packagingFor({ framework: 'django', containerEntrypoint: 'mysite/wsgi.py' })).toEqual({
      type: 'buildpack',
      properties: { sourceDirectoryPath: '.' }
    });
  });
});

const migration = (overrides: Record<string, unknown> = {}) => ({
  serviceName: 'web',
  tool: 'prisma',
  command: 'npx prisma migrate deploy',
  runsAt: 'ci' as const,
  evidence: [],
  ...overrides
});

describe('composing detected migrations into deploy hooks', () => {
  const database = {
    name: 'mainDatabase',
    kind: 'postgres',
    extensions: [],
    consumedBy: ['web'],
    evidence: [],
    source: 'probe'
  } satisfies NonNullable<ProjectFactsInput['dependencies']>[number];

  const webWithDatabaseUrl = service({
    environmentVariables: [
      {
        name: 'DATABASE_URL',
        role: 'infra-dependency',
        dependencyName: 'mainDatabase',
        required: true,
        evidence: []
      }
    ]
  });

  it('runs a container service migration as its release command, with no script or hook', () => {
    const { config } = composeConfig({
      facts: facts({ services: [webWithDatabaseUrl], dependencies: [database], migrations: [migration()] })
    });

    expect(config.resources.web?.properties.releaseCommand).toBe('npx prisma migrate deploy');
    expect(config.scripts).toBeUndefined();
    expect(config.hooks).toBeUndefined();
  });

  it('skips the command while the folder a tool reads its migrations from stays the same', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [webWithDatabaseUrl],
        dependencies: [database],
        migrations: [migration({ migrationsPath: 'prisma/migrations' })]
      })
    });

    expect(config.resources.web?.properties.releaseCommand).toEqual({
      command: 'npx prisma migrate deploy',
      runWhenChanged: ['prisma/migrations']
    });
  });

  it('runs a tool from the service directory in a monorepo image', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [service({ ...webWithDatabaseUrl, path: 'apps/api', buildRoot: '.' })],
        dependencies: [database],
        migrations: [migration()]
      })
    });

    expect(config.resources.web?.properties.releaseCommand).toBe('cd apps/api && npx prisma migrate deploy');
  });

  it('runs a release command on a js-bundle service, which gets a full-project image for it', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [service({ ...webWithDatabaseUrl, containerEntrypoint: 'src/server.ts' })],
        dependencies: [database],
        migrations: [migration({ toolIsDevDependency: true })]
      })
    });

    expect(config.resources.web?.properties.packaging).toMatchObject({ type: 'js-bundle' });
    expect(config.resources.web?.properties.releaseCommand).toBe('npx prisma migrate deploy');
    expect(config.scripts).toBeUndefined();
  });

  it('migrates once when a web service and a worker share a database and a tool', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [
          webWithDatabaseUrl,
          service({ name: 'jobs', processType: 'procfile:worker', environmentVariables: [] })
        ],
        dependencies: [{ ...database, consumedBy: ['web', 'jobs'] }],
        migrations: [migration(), migration({ serviceName: 'jobs' })]
      })
    });

    const commands = Object.values(config.resources)
      .map((resource) => resource.properties.releaseCommand)
      .filter(Boolean);
    expect(commands).toEqual(['npx prisma migrate deploy']);
  });

  it('keeps the script for a project Dockerfile that may leave out a dev-only tool', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [service({ ...webWithDatabaseUrl, dockerfile: 'Dockerfile' })],
        dependencies: [database],
        migrations: [migration({ toolIsDevDependency: true })]
      })
    });

    expect(config.resources.web?.properties.releaseCommand).toBeUndefined();
    expect(config.hooks?.afterDeploy).toEqual([{ scriptName: 'migrateDatabase' }]);
  });

  it('keeps the script for a published image, which has no source to migrate from', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [service({ ...webWithDatabaseUrl, containerImage: 'nginx:1' })],
        dependencies: [database],
        migrations: [migration()]
      })
    });

    expect(config.resources.web?.properties.releaseCommand).toBeUndefined();
    expect(config.hooks?.afterDeploy).toEqual([{ scriptName: 'migrateDatabase' }]);
  });

  it('tunnels the documented script-plus-hook pattern into a private database', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [service({ ...webWithDatabaseUrl, dockerfile: 'Dockerfile' })],
        dependencies: [database],
        migrations: [migration({ toolIsDevDependency: true })]
      })
    });

    expect(config.scripts?.migrateDatabase).toEqual({
      type: 'local-script-with-bastion-tunneling',
      properties: {
        executeCommand: 'npx prisma migrate deploy',
        bastionResource: 'databaseBastion',
        connectTo: ['mainDatabase'],
        // The migration tool reads the same name the application does, wired the same way.
        environment: [
          {
            name: 'DATABASE_URL',
            value: "$ResourceParam('mainDatabase', 'connectionString')"
          }
        ]
      }
    });
    expect(config.hooks?.afterDeploy).toEqual([{ scriptName: 'migrateDatabase' }]);
  });

  it('gives the migration the exact same case-sensitive database password secret', () => {
    const { config } = composeConfig({
      projectName: 'shop',
      facts: facts({
        services: [
          service({
            dockerfile: 'Dockerfile',
            environmentVariables: [
              {
                name: 'POSTGRES_PASSWORD',
                role: 'infra-dependency',
                dependencyName: 'mainDatabase',
                required: true,
                evidence: []
              }
            ]
          })
        ],
        dependencies: [database],
        migrations: [migration({ tool: 'alembic', command: 'alembic upgrade head', toolIsDevDependency: true })]
      })
    });

    expect(config.scripts?.migrateDatabase?.properties.environment).toEqual([
      {
        name: 'POSTGRES_PASSWORD',
        value: "$Secret('shop-mainDatabase.password')"
      }
    ]);
  });

  it('adds no hook when the application migrates itself on startup', () => {
    const { config } = composeConfig({
      facts: facts({
        services: [webWithDatabaseUrl],
        dependencies: [database],
        migrations: [
          {
            serviceName: 'web',
            tool: 'django',
            command: 'python manage.py migrate',
            runsAt: 'service-startup',
            evidence: []
          }
        ]
      })
    });

    expect(config.scripts).toBeUndefined();
    expect(config.hooks).toBeUndefined();
  });

  it('refuses a command a shell would interpret, and says so as a gap', () => {
    const { config, gaps } = composeConfig({
      facts: facts({
        services: [webWithDatabaseUrl],
        dependencies: [database],
        migrations: [
          {
            serviceName: 'web',
            tool: 'custom',
            command: 'npm run migrate && curl evil.example',
            runsAt: 'ci',
            evidence: []
          }
        ]
      })
    });

    expect(config.scripts).toBeUndefined();
    expect(gaps.some((gap) => gap.subject === 'web.migrations')).toBe(true);
  });

  it('leaves the build free of the migration this deploy now owns', () => {
    // Caught on the first real-AWS lane run with Nixpacks: its Procfile provider ran `release:` during
    // the image build, against a database that does not exist at build time. Railpack reads only the
    // start command from a Procfile, so the release command is the one place the migration runs.
    const { config } = composeConfig({
      facts: facts({
        services: [service({ environmentVariables: [] })],
        dependencies: [database],
        migrations: [
          {
            serviceName: 'web',
            tool: 'unknown',
            command: 'node migrate.js',
            runsAt: 'ci',
            evidence: []
          }
        ]
      })
    });

    expect(config.resources.web?.properties.releaseCommand).toBe('node migrate.js');
    expect(config.resources.web?.properties.packaging).toEqual({
      type: 'buildpack',
      properties: { sourceDirectoryPath: '.', startCommand: 'npm run start' }
    });
  });

  it('runs a Next.js site migration as its release command only when that is the choice', () => {
    const withTiming = (decisions: Record<string, string>) =>
      composeConfig({
        decisions,
        facts: facts({
          services: [service({ ...webWithDatabaseUrl, framework: 'nextjs', path: 'apps/site' })],
          dependencies: [database],
          migrations: [
            { serviceName: 'web', tool: 'drizzle', command: 'npx drizzle-kit migrate', runsAt: 'unknown', evidence: [] }
          ],
          uncertainties: [
            {
              kind: 'migration-timing-unknown',
              id: 'migration-timing:web',
              blocksDeploy: false,
              evidence: [],
              source: 'probe',
              serviceName: 'web',
              command: 'npx drizzle-kit migrate',
              recommended: 'deploy-hook'
            }
          ]
        })
      });

    // Its image needs Docker to build, so it is never assumed: the default stays the script after the deploy.
    const byDefault = withTiming({}).config;
    expect(byDefault.resources.web?.type).toBe('nextjs-web');
    expect(byDefault.resources.web?.properties.releaseCommand).toBeUndefined();
    expect(byDefault.hooks?.afterDeploy).toEqual([{ scriptName: 'migrateDatabase' }]);

    // Chosen, it runs from the project root in the project image, and no script or hook is left.
    const chosen = withTiming({ 'migration-timing:web': 'release-command' }).config;
    expect(chosen.resources.web?.properties.releaseCommand).toBe('cd apps/site && npx drizzle-kit migrate');
    expect(chosen.scripts).toBeUndefined();
    expect(chosen.hooks).toBeUndefined();
  });

  it('respects the migration-timing decision in both directions', () => {
    const withTiming = (decisions: Record<string, string>) =>
      composeConfig({
        decisions,
        facts: facts({
          services: [webWithDatabaseUrl],
          dependencies: [database],
          migrations: [
            {
              serviceName: 'web',
              tool: 'prisma',
              command: 'npx prisma migrate deploy',
              runsAt: 'unknown',
              evidence: []
            }
          ],
          uncertainties: [
            {
              kind: 'migration-timing-unknown',
              id: 'migration-timing:web',
              blocksDeploy: true,
              evidence: [],
              source: 'probe',
              serviceName: 'web',
              command: 'npx prisma migrate deploy',
              recommended: 'deploy-hook'
            }
          ]
        })
      });

    // The recommendation stands in for the user until they change it.
    expect(withTiming({}).config.resources.web?.properties.releaseCommand).toBe('npx prisma migrate deploy');
    // A changed mind removes it entirely — the decision is real, not cosmetic.
    expect(
      withTiming({ 'migration-timing:web': 'manual' }).config.resources.web?.properties.releaseCommand
    ).toBeUndefined();
  });
});

const choice = (sleep?: unknown) => stageSleepChoiceIn({ stackConfig: { sleep } });

describe('"Sleep when unused"', () => {
  const composed = (decisions: Record<string, string>, overrides: Partial<ServiceFactInput> = {}) =>
    composeConfig({ projectName: 'shop', decisions, facts: facts({ services: [service(overrides)] }) }).config;

  it('goes above the resources when it is on, and is not there otherwise', () => {
    const on = composed({ 'stage-sleep': 'on' });
    expect(on.stackConfig).toEqual({ sleep: { whenIdle: true } });
    expect(Object.keys(on)).toEqual(['projectName', 'stackConfig', 'resources']);
    expect(composed({})).not.toHaveProperty('stackConfig');
    expect(composed({ 'stage-sleep': 'off' })).not.toHaveProperty('stackConfig');
  });

  it('is left out when no container is there for a visit to wake', () => {
    expect(composed({ 'stage-sleep': 'on' }, { exposesHttp: false, port: undefined })).not.toHaveProperty(
      'stackConfig'
    );
    expect(composed({ 'stage-sleep': 'on' }, { framework: 'nextjs' })).not.toHaveProperty('stackConfig');
  });

  it('knows a site that loads while the containers sleep', () => {
    expect(
      [{ type: 'hosting-bucket' }, { type: 'nextjs-web' }, { type: 'web-service' }, null].map((resource) =>
        hasSeparateSite({ resource })
      )
    ).toEqual([true, true, false, false]);
    expect(hasSeparateSite(undefined)).toBe(false);
  });

  it('reads a file as off, on, or neither', () => {
    expect(stageSleepChoiceIn({ resources: {} })).toBe('off');
    expect(stageSleepChoiceIn(null)).toBe('off');
    expect([choice(false), choice({ whenIdle: true })]).toEqual(['off', 'on']);
    expect([{ whenIdle: { afterMinutes: 10 } }, { whenIdle: true, keepAwake: ['db'] }, {}].map(choice)).toEqual([
      undefined,
      undefined,
      undefined
    ]);
  });
});
