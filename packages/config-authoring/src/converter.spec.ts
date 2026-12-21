import { describe, expect, test } from 'bun:test';
import { compileFunction } from 'node:vm';
import { convertAuthoringConfigToYaml, convertYamlToTypescript } from './converter.js';
import * as runtime from './index.js';
import { Bucket, defineConfig } from './index.js';
import { getConfigSettings } from './tooling.js';
import { parseYaml } from './yaml.js';

/** Evaluate converter output against this runtime; the test owns the generated source, so running it is safe. */
const evaluateGeneratedTypescript = (code: string) => {
  const javascript = new Bun.Transpiler({ loader: 'ts' })
    .transformSync(code)
    .replace(/import\s*\{([^}]*)\}\s*from\s*["']stacktape["'];?/, 'const {$1} = runtime;')
    .replace('export default', 'return');
  return compileFunction(javascript, ['runtime'])(runtime) as ReturnType<typeof defineConfig>;
};

describe('configuration conversion', () => {
  test('TypeScript classes become plain YAML without leaking authoring-only fields', () => {
    const config = defineConfig({ projectName: 'converter-smoke' }, () => ({
      variables: { answer: 'yes' },
      resources: { uploads: new Bucket({ versioning: true }) }
    }));
    const yaml = convertAuthoringConfigToYaml(config);
    const converted = parseYaml<{
      projectName: string;
      variables: { answer: string };
      resources: { uploads: { type: string; properties: { versioning: boolean } } };
    }>(yaml);

    expect(converted).toEqual({
      projectName: 'converter-smoke',
      variables: { answer: 'yes' },
      resources: { uploads: { type: 'bucket', properties: { versioning: true } } }
    });
    expect(yaml).toContain('answer: "yes"');
    expect(yaml).not.toContain('transforms:');
  });

  test('writes variables as an object wherever the model lists them', () => {
    const yaml = `
resources:
  login:
    type: synthetic-test
    properties:
      test: { type: browser, properties: { scriptPath: tests/login.ts } }
      environment: [{ name: USER, value: demo }]
  site:
    type: hosting-bucket
    properties:
      uploadDirectoryPath: dist
      injectEnvironment: [{ name: API_URL, value: "$ResourceParam('api', 'url')" }]
  workload:
    type: multi-container-workload
    properties:
      resources: { cpu: 1, memory: 1024 }
      containers:
        - name: web
          packaging: { type: prebuilt-image, properties: { image: nginx } }
          environment: [{ name: PORT, value: 80 }]
  api: { type: http-api-gateway }
`;
    // The type tests in \`type-properties.acceptance.ts\` hold the same three forms.
    const typescript = convertYamlToTypescript(yaml);
    expect(typescript).toContain('environment: {\n      USER: "demo"');
    expect(typescript).toContain('injectEnvironment: {\n      API_URL: api.url');
    expect(typescript).toContain('PORT: 80');
    const { resources } = evaluateGeneratedTypescript(typescript)({} as never).config;
    expect(resources.login).toMatchObject({ properties: { environment: [{ name: 'USER', value: 'demo' }] } });
    expect(resources.site).toMatchObject({
      properties: { injectEnvironment: [{ name: 'API_URL', value: "$ResourceParam('api','url')" }] }
    });
    expect(resources.workload).toMatchObject({
      properties: { containers: [{ environment: [{ name: 'PORT', value: 80 }] }] }
    });
  });

  test('never evaluates TypeScript source text', () => {
    expect(() => convertAuthoringConfigToYaml('globalThis.compromised = true' as never)).toThrow(
      'Expected an already-loaded Stacktape authoring config, not source text.'
    );
  });

  test('refuses to discard resource transforms that YAML cannot represent', () => {
    const config = defineConfig(() => ({
      resources: {
        uploads: new Bucket({
          transforms: {
            bucket: (properties) => ({ ...properties, VersioningConfiguration: { Status: 'Enabled' } })
          }
        })
      }
    }));

    expect(() => convertAuthoringConfigToYaml(config)).toThrow(
      'Cannot convert resource transforms from TypeScript to YAML (CloudFormation resources: `UploadsBucket`).'
    );
  });

  test('refuses transforms on a directly supplied authoring object too', () => {
    const config = {
      resources: {
        uploads: new Bucket({
          transforms: {
            bucket: (properties) => ({
              ...properties,
              VersioningConfiguration: { Status: 'Enabled' }
            })
          }
        })
      }
    };

    expect(() => convertAuthoringConfigToYaml(config)).toThrow(
      'Cannot convert resource transforms from TypeScript to YAML (CloudFormation resources: `UploadsBucket`).'
    );
  });

  test('refuses to discard a final transform that YAML cannot represent', () => {
    const config = defineConfig(() => ({
      resources: {},
      finalTransform: (template) => template
    }));

    expect(() => convertAuthoringConfigToYaml(config)).toThrow(
      'Cannot convert a final template transform from TypeScript to YAML.'
    );
  });

  test('YAML project settings become the defineConfig settings object and survive a round trip', () => {
    const yaml =
      'projectName: shop\nregion: eu-west-1\nresources:\n  uploads:\n    type: bucket\n    properties:\n      versioning: true\n';
    const typescript = convertYamlToTypescript(yaml);

    expect(typescript).toContain('export default defineConfig({ projectName: "shop", region: "eu-west-1" }, () => {');
    expect(typescript).not.toMatch(/return \{[^]*projectName/);
    const defined = evaluateGeneratedTypescript(typescript);
    expect(getConfigSettings(defined)).toEqual({ projectName: 'shop', region: 'eu-west-1' });
    expect(parseYaml<unknown>(convertAuthoringConfigToYaml(defined))).toEqual(parseYaml<unknown>(yaml));
  });

  test('YAML without project settings keeps the one-argument form', () => {
    const typescript = convertYamlToTypescript('resources:\n  uploads:\n    type: bucket\n');
    expect(typescript).toContain('export default defineConfig(() => {');
  });

  test('TypeScript to YAML keeps declared settings and runs the callback with them', () => {
    const seen: unknown[] = [];
    const config = defineConfig({ projectName: 'shop', region: 'eu-central-1' }, ({ projectName, region }) => {
      seen.push({ projectName, region });
      return { resources: { uploads: new Bucket({}) } };
    });

    expect(parseYaml<Record<string, unknown>>(convertAuthoringConfigToYaml(config))).toEqual({
      projectName: 'shop',
      region: 'eu-central-1',
      resources: { uploads: { type: 'bucket', properties: {} } }
    });
    expect(seen).toEqual([{ projectName: 'shop', region: 'eu-central-1' }]);
  });
});

/** Converts, checks that the result compiles back to the same configuration, and returns the TypeScript. */
const convertAndCompare = (yaml: string): string => {
  const typescript = convertYamlToTypescript(yaml);
  const roundTrip = convertAuthoringConfigToYaml(evaluateGeneratedTypescript(typescript));
  expect(parseYaml<unknown>(roundTrip)).toEqual(parseYaml<unknown>(yaml));
  return typescript;
};

describe('YAML to TypeScript', () => {
  test('lists one resource and one script per line, and indents the file', () => {
    expect(
      convertAndCompare(`
resources:
  jobs: { type: sqs-queue, properties: {} }
  uploads: { type: bucket, properties: { versioning: true } }
scripts:
  seed: { type: local-script, properties: { executeCommand: npm run seed } }
`)
    ).toBe(`import { Bucket, LocalScript, SqsQueue, defineConfig } from 'stacktape';

export default defineConfig(() => {
  const jobs = new SqsQueue({});
  const uploads = new Bucket({
    versioning: true
  });

  const seed = new LocalScript({
    executeCommand: "npm run seed"
  });

  return {
    resources: {
      jobs,
      uploads
    },
    scripts: {
      seed
    }
  };
});`);
  });

  test('uses the class of the position, at every depth', () => {
    const typescript = convertAndCompare(`
resources:
  users: { type: user-auth-pool, properties: {} }
  graph:
    type: appsync-api
    properties:
      authentication: { type: user-auth-pool, properties: { userAuthPoolName: users } }
      schemaFilePath: schema.graphql
  uploads:
    type: bucket
    properties:
      lifecycleRules:
        - { type: class-transition, properties: { daysAfterUpload: 30, storageClass: GLACIER } }
  cache:
    type: redis
    properties:
      engine: { type: valkey-serverless }
      defaultUserPassword: secret
  api:
    type: web-service
    properties:
      packaging: { type: js-bundle, properties: { entryfilePath: src/api.ts } }
      resources: { cpu: 1, memory: 1024 }
      loadBalancing: { type: application-load-balancer, properties: { healthcheckPath: /health } }
      alarms:
        - trigger: { type: application-load-balancer-error-rate, properties: { thresholdPercent: 5 } }
          notificationChannels:
            - { type: slack-app, properties: { channel: "#alerts" } }
  internal:
    type: private-service
    properties:
      packaging: { type: prebuilt-image, properties: { image: nginx } }
      resources: { cpu: 1, memory: 1024 }
      loadBalancing: { type: application-load-balancer }
  site:
    type: uptime-check
    properties:
      url: https://example.com
      assertions:
        - { type: status-code, properties: { accepted: [200, 204] } }
  worker:
    type: function
    properties:
      packaging: { type: js-bundle, properties: { entryfilePath: src/worker.ts } }
`);

    for (const code of [
      'authentication: new AppSyncUserAuthPoolAuthentication({\n      userAuthPoolName: users\n    })',
      'new ClassTransitionLifecycleRule({',
      'engine: new ValkeyServerlessEngine()',
      'loadBalancing: new WebServiceAlbLoadBalancing({',
      'alarms: [\n      new Alarm({\n        trigger: new ApplicationLoadBalancerErrorRateTrigger({',
      'new SlackAppIntegration({',
      'loadBalancing: new PrivateServiceAlbLoadBalancing()',
      'accepted: [200, 204]',
      'packaging: new JsBundleImagePackaging({\n      entryfilePath: "src/api.ts"',
      'packaging: new JsBundleLambdaPackaging({\n      entryfilePath: "src/worker.ts"'
    ]) {
      expect(typescript).toContain(code);
    }
    expect(typescript).not.toMatch(/\btype: /);
  });

  test('refers to resources and scripts by variable, in an order that declares them first', () => {
    const typescript = convertAndCompare(`
resources:
  worker:
    type: function
    properties:
      packaging: { type: js-bundle, properties: { entryfilePath: src/worker.ts } }
      events:
        - { type: sqs, properties: { sqsQueueName: jobs } }
      connectTo: [uploads, aws:ses]
  jobs:
    type: sqs-queue
    properties:
      redrivePolicy: { targetSqsQueueName: failedJobs, maxReceiveCount: 3 }
  failedJobs: { type: sqs-queue, properties: {} }
  uploads: { type: bucket, properties: {} }
scripts:
  migrate: { type: local-script, properties: { executeCommand: npm run migrate, connectTo: [uploads] } }
hooks:
  afterDeploy:
    - scriptName: migrate
stackConfig:
  sleep: { keepAwake: [worker] }
`);

    expect(typescript).toContain('sqsQueueName: jobs\n');
    expect(typescript).toContain('targetSqsQueueName: failedJobs,');
    expect(typescript).toContain('connectTo: [uploads, "aws:ses"]');
    expect(typescript).toContain('connectTo: [uploads]');
    expect(typescript).toContain('scriptName: migrate\n');
    expect(typescript).toContain('keepAwake: [worker]');
    const declared = [...typescript.matchAll(/const (\w+) =/g)].map(([, name]) => name);
    expect(declared).toEqual(['failedJobs', 'jobs', 'uploads', 'worker', 'migrate']);
    // The returned object keeps the order of the YAML.
    expect(typescript).toContain('resources: {\n      worker,\n      jobs,\n      failedJobs,\n      uploads\n    }');
  });

  test('keeps the name where a variable is not possible', () => {
    const typescript = convertAndCompare(`
resources:
  first:
    type: function
    properties:
      packaging: { type: js-bundle, properties: { entryfilePath: src/first.ts } }
      connectTo: [second, first, elsewhere]
  second:
    type: function
    properties:
      packaging: { type: js-bundle, properties: { entryfilePath: src/second.ts } }
      connectTo: [first]
`);
    // In a cycle only one of the two can come first.
    expect(typescript).toContain('connectTo: ["first"]');
    expect(typescript).toContain('connectTo: [second, "first", "elsewhere"]');
  });

  test('renames variables that TypeScript or an import would not allow', () => {
    const typescript = convertAndCompare(`
resources:
  class: { type: sqs-queue, properties: {} }
  Bucket: { type: bucket, properties: {} }
  seed: { type: bucket, properties: {} }
scripts:
  seed: { type: local-script, properties: { executeCommand: npm run seed, connectTo: [Bucket] } }
`);
    expect(typescript).toContain('class: classResource,\n      Bucket: BucketResource,\n      seed\n');
    expect(typescript).toContain('connectTo: [BucketResource]');
    expect(typescript).toContain('scripts: {\n      seed: seedScript\n    }');
  });

  test('turns resource parameters into properties of the variable', () => {
    const yaml = `
resources:
  api:
    type: web-service
    properties:
      packaging: { type: js-bundle, properties: { entryfilePath: src/api.ts } }
      resources: { cpu: 1, memory: 1024 }
      environment:
        - { name: DATABASE_URL, value: "$ResourceParam('database', 'connectionString')" }
        - { name: CACHE, value: "redis://$ResourceParam('database', 'host'):6379/$Stage()" }
        - { name: PRICE, value: "$CfFormat('{}:{}', $ResourceParam('database', 'host'), $ResourceParam('database', 'port'))" }
        - { name: RETRIES, value: 3 }
        - { name: UNKNOWN, value: "$ResourceParam('database', 'notAParameter')" }
        - { name: TOKEN, value: "$Secret('token')" }
  database:
    type: relational-database
    properties:
      engine: { type: postgres, properties: { version: "17", primaryInstance: { instanceSize: db.t4g.micro } } }
      credentials: { masterUserPassword: "$Secret('database')" }
`;
    const typescript = convertYamlToTypescript(yaml);
    expect(typescript).toContain(`environment: {
      DATABASE_URL: database.connectionString,
      CACHE: $CfFormat("redis://{}:6379/{}", database.host, "$Stage()"),
      PRICE: $CfFormat("{}:{}", database.host, database.port),
      RETRIES: 3,
      UNKNOWN: "$ResourceParam('database', 'notAParameter')",
      TOKEN: "$Secret('token')"
    }`);

    const { config } = evaluateGeneratedTypescript(typescript)({} as never);
    const { environment } = config.resources.api!.properties as { environment: unknown };
    expect(environment).toEqual([
      { name: 'DATABASE_URL', value: "$ResourceParam('database','connectionString')" },
      {
        name: 'CACHE',
        value: `$CfFormat("redis://{}:6379/{}",$ResourceParam('database','host'),$Stage())`
      },
      {
        name: 'PRICE',
        value: `$CfFormat("{}:{}",$ResourceParam('database','host'),$ResourceParam('database','port'))`
      },
      { name: 'RETRIES', value: 3 },
      { name: 'UNKNOWN', value: "$ResourceParam('database', 'notAParameter')" },
      { name: 'TOKEN', value: "$Secret('token')" }
    ]);
  });

  test('keeps resource overrides, and writes what no class can express as a plain value', () => {
    const typescript = convertAndCompare(`
variables:
  isEnabled: true
resources:
  uploads:
    type: bucket
    properties: { versioning: true }
    overrides: { UploadsBucket: { BucketName: my-bucket } }
  shared: $File('shared.yml').bucket
  imported: { type: bucket, properties: "$File('bucket.yml')" }
  worker:
    type: function
    properties:
      packaging: { type: js-bundle, properties: "$File('packaging.yml')" }
      connectTo: [imported]
cloudformationResources:
  Topic:
    Type: AWS::SNS::Topic
    Properties: { environment: [{ name: A, value: B }] }
`);
    expect(typescript).toContain(`new Bucket({
    versioning: true,
    overrides: {
      UploadsBucket: {
        BucketName: "my-bucket"
      }
    }
  })`);
    expect(typescript).toContain('shared: "$File(\'shared.yml\').bucket"');
    expect(typescript).toContain('imported: {\n        type: "bucket",');
    expect(typescript).toContain('connectTo: ["imported"]');
    expect(typescript).toContain('packaging: {\n      type: "js-bundle",');
  });

  test('rejects resource and script types that do not exist', () => {
    expect(() => convertYamlToTypescript('resources:\n  a: { type: bucke }\n')).toThrow('Unknown resource type: bucke');
    expect(() => convertYamlToTypescript('scripts:\n  a: { type: shell }\n')).toThrow('Unknown script type: shell');
  });
});
