/**
 * The environment-usage enrichment: which service reads which variable, and what each one is for.
 *
 * The properties these tests protect: a secret the code reads becomes a named, cited need rather
 * than a runtime surprise; a variable links to a dependency only when that link is unambiguous;
 * build-time reads are recognized as such; and test rigs, platform variables and other services'
 * files never leak into a service's list.
 */

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { assembleCandidateFacts } from './assemble';
import { environmentProbe } from './probes/environment';
import { languageManifestProbe } from './probes/language-manifests';
import { lambdaSourceProbe } from './probes/lambda-source';
import { manifestProbe } from './probes/manifest';
import { paasManifestsProbe } from './probes/paas-manifests';
import { messagingCallsProbe } from './probes/messaging-calls';
import { serverEntrypointProbe } from './probes/server-entrypoint';

const PROBES = [manifestProbe, environmentProbe];

let root: string;

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

const makeRepo = async (files: Record<string, string>): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'stp-env-usage-'));
  await Promise.all(
    Object.entries(files).map(async ([path, contents]) => {
      const absolute = join(directory, path);
      await mkdir(join(absolute, '..'), { recursive: true });
      await writeFile(absolute, contents, 'utf8');
    })
  );
  return directory;
};

/** A source file exporting a handler typed with an aws-lambda event. */
const typedHandler = (event: string, body: string) =>
  [`import type { ${event} } from 'aws-lambda';`, body, `export default async (event: ${event}) => event;`, ''].join(
    '\n'
  );

describe('environment-usage enrichment', () => {
  it('checks config before the source limit and connects a variable the manifest only names', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({ name: 'api', scripts: { start: 'node server.js' } }),
      'app.json': JSON.stringify({ name: 'api', env: { S3_BUCKET: { required: false } } }),
      '.env.production.sample': 'S3_BUCKET=sample',
      ...Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`app/page${i}.js`, 'export default 0;'])),
      'config/settings.js': 'export const bucket = process.env.S3_BUCKET;'
    });
    const { facts } = await assembleCandidateFacts({ root, probes: [paasManifestsProbe, ...PROBES] });
    expect(facts.dependencies).toMatchObject([{ kind: 'object-storage', consumedBy: ['api'] }]);
    expect(facts.services[0]?.environmentVariables).toMatchObject([
      { name: 'S3_BUCKET', dependencyName: 'storageBucket' }
    ]);
  });

  it.each([
    ['process.env.PORT', 'app.listen(config.port);', 'export const config = { port: process.env.PORT };', true],
    ['a destructured PORT', 'app.listen(port);', 'export const { PORT: port = 4000 } = process.env;', true],
    ['an env schema', 'app.listen(env.PORT);', 'export const env = cleanEnv(process.env, {\n  PORT: port()\n});', true],
    ['a constant named PORT', 'app.listen(PORT + offset);', 'export const PORT = 4000;', false],
    ['another variable', 'app.listen(config.port);', 'export const config = { port: process.env.APP_PORT };', false]
  ])('notes that a server listens on PORT when it reads %s', async (_name, server, config, follows) => {
    root = await makeRepo({
      'package.json': JSON.stringify({ name: 'api', dependencies: { express: '5.0.0' } }),
      'src/server.js': `import './config.js';\nconst app = express();\n${server}\n`,
      'src/config.js': `${config}\n`
    });
    const { facts, filesRead } = await assembleCandidateFacts({ root, probes: [manifestProbe, serverEntrypointProbe] });
    expect(filesRead).toContain('package.json');
    expect(new Set(filesRead).size).toBe(filesRead.length);
    const notes = (facts.services[0]?.listenerNotes ?? []).filter((note) => note.kind === 'port-variable');
    expect(notes).toEqual(follows ? [{ kind: 'port-variable', path: 'src/config.js' }] : []);
    // `PORT` itself stays out of the variables: Stacktape sets it.
    expect(facts.services[0]?.environmentVariables.map((variable) => variable.name)).not.toContain('PORT');
  });

  it('recognizes JS bindings, aliases and defaults without matching examples, assignments or partial names', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({ name: 'api', scripts: { start: 'node server.js' } }),
      'server.js': [
        '// process.env.COMMENT_TOKEN',
        'const example = "process.env.EXAMPLE_TOKEN";',
        'process.env.WRITTEN_TOKEN = createToken();',
        'const {',
        '  API_TOKEN: token,',
        '  LOG_LEVEL = "info", SIGNING_KEY = requireEnv(), PORT',
        '} = process.env;',
        'const flag = import.meta.env["FEATURE_FLAG"];',
        'const key = Bun.env?.[ "APP_KEY" ];',
        'const value = process.env.MixedCase;',
        'const db = process.env.DB;',
        'const endpoint = `https://host/${process.env.TENANT_ID}`;'
      ].join('\n')
    });
    const { facts } = await assembleCandidateFacts({ root, probes: PROBES });
    const variables = facts.services[0]!.environmentVariables;
    expect(variables.map((v) => v.name).toSorted()).toEqual([
      'API_TOKEN',
      'APP_KEY',
      'DB',
      'FEATURE_FLAG',
      'LOG_LEVEL',
      'SIGNING_KEY',
      'TENANT_ID'
    ]);
    expect(variables.find((v) => v.name === 'API_TOKEN')).toMatchObject({
      role: 'third-party-secret',
      required: true,
      evidence: [{ line: 5, quote: 'API_TOKEN' }]
    });
    expect(variables.find((v) => v.name === 'LOG_LEVEL')?.required).toBe(false);
    expect(variables.find((v) => v.name === 'SIGNING_KEY')?.required).toBe(true);
    expect(variables.find((v) => v.name === 'FEATURE_FLAG')?.role).toBe('build-time');
  });

  it('respects optional schema fields without hiding a required read of the same key', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({ name: 'api', scripts: { start: 'node server.js' } }),
      'env.ts': [
        'const schema = z.object({',
        '  SLACK_TOKEN: z.string().optional(),',
        '  EMAIL_KEY: z.string().optional(),',
        '  API_SECRET: z.string(),',
        '});',
        'const runtimeEnv = {',
        '  SLACK_TOKEN: process.env.BOT_TOKEN,',
        '  EMAIL_KEY: process.env.EMAIL_KEY,',
        '  API_SECRET: process.env.API_SECRET,',
        '};'
      ].join('\n'),
      'server.js': 'send(process.env.EMAIL_KEY);'
    });
    const { facts } = await assembleCandidateFacts({ root, probes: PROBES });
    expect(Object.fromEntries(facts.services[0]!.environmentVariables.map((v) => [v.name, v.required]))).toEqual({
      BOT_TOKEN: false,
      EMAIL_KEY: true,
      API_SECRET: true
    });
  });

  it('distinguishes defaults from commas outside a Python or Deno lookup', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({ name: 'api', scripts: { start: 'node server.js' } }),
      'server.js': 'send(Deno.env.get("APP_TOKEN") ?? "dev", true);',
      'settings.py': 'connect(os.getenv("DATABASE_URL"), timeout=3)\nlevel = os.getenv("LOG_LEVEL", "info")'
    });
    const { facts } = await assembleCandidateFacts({ root, probes: PROBES });
    expect(Object.fromEntries(facts.services[0]!.environmentVariables.map((v) => [v.name, v.required]))).toEqual({
      APP_TOKEN: false,
      DATABASE_URL: true,
      LOG_LEVEL: false
    });
  });

  it('turns source-level reads into classified, cited variable needs', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({
        name: 'orders',
        scripts: { start: 'node src/index.js' },
        dependencies: { express: '^4.19.0' }
      }),
      '.env': [
        'DATABASE_URL=postgres://localhost:5432/app',
        'REDIS_URL=redis://localhost:6379',
        'STRIPE_SECRET_KEY=sk_test_placeholder',
        ''
      ].join('\n'),
      'src/index.js': [
        'const stripeKey = process.env.STRIPE_SECRET_KEY;',
        'const databaseUrl = process.env.DATABASE_URL;',
        'const redisUrl = process.env.REDIS_URL;',
        "const logLevel = process.env.LOG_LEVEL || 'info';",
        'const port = process.env.PORT || 3000;',
        ''
      ].join('\n'),
      // A test rig reading a variable is not the deployed process reading it.
      'test/setup.test.js': "process.env.ONLY_IN_TESTS = '1';"
    });

    const { facts } = await assembleCandidateFacts({ root, probes: PROBES });
    const service = facts.services.find((entry) => entry.name === 'orders');
    expect(service).toBeDefined();
    const byName = Object.fromEntries((service?.environmentVariables ?? []).map((entry) => [entry.name, entry]));

    // The secret is the headline: named, classified, and cited by expression — never by whole line.
    expect(byName.STRIPE_SECRET_KEY?.role).toBe('third-party-secret');
    expect(byName.STRIPE_SECRET_KEY?.required).toBe(true);
    expect(byName.STRIPE_SECRET_KEY?.evidence[0]?.file).toBe('src/index.js');
    expect(byName.STRIPE_SECRET_KEY?.evidence[0]?.quote).toBe('process.env.STRIPE_SECRET_KEY');

    // `DATABASE_URL` names no engine, but the repository holds exactly one database.
    expect(byName.DATABASE_URL?.role).toBe('infra-dependency');
    expect(byName.DATABASE_URL?.dependencyName).toBe('mainDatabase');
    expect(byName.REDIS_URL?.role).toBe('infra-dependency');
    expect(byName.REDIS_URL?.dependencyName).toBe('cache');

    // A read with its own fallback is a preference, not a requirement.
    expect(byName.LOG_LEVEL?.role).toBe('runtime-config');
    expect(byName.LOG_LEVEL?.required).toBe(false);

    // Platform-owned and test-only variables never appear.
    expect(byName.PORT).toBeUndefined();
    expect(byName.ONLY_IN_TESTS).toBeUndefined();

    // A service whose own code reads the variable is a proven consumer of the dependency.
    const database = facts.dependencies.find((entry) => entry.name === 'mainDatabase');
    const cache = facts.dependencies.find((entry) => entry.name === 'cache');
    expect(database?.consumedBy).toContain('orders');
    expect(cache?.consumedBy).toContain('orders');
  });

  it('recognizes build-time reads by prefix and by import.meta mechanism', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({
        name: 'storefront',
        scripts: { start: 'node server.js' },
        dependencies: { express: '^4.19.0' }
      }),
      'server.js': [
        'const apiUrl = process.env.NEXT_PUBLIC_API_URL;',
        'const flag = import.meta.env.FEATURE_FLAG;',
        ''
      ].join('\n')
    });

    const { facts } = await assembleCandidateFacts({ root, probes: PROBES });
    const service = facts.services.find((entry) => entry.name === 'storefront');
    const byName = Object.fromEntries((service?.environmentVariables ?? []).map((entry) => [entry.name, entry]));

    expect(byName.NEXT_PUBLIC_API_URL?.role).toBe('build-time');
    // No build-time prefix, but an `import.meta.env` read bakes into the bundle regardless.
    expect(byName.FEATURE_FLAG?.role).toBe('build-time');
  });

  it('attributes reads to the deepest service that owns the file', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({ name: 'workspace-root', private: true, workspaces: ['apps/*'] }),
      'apps/api/package.json': JSON.stringify({
        name: 'api',
        scripts: { start: 'node src/index.js' },
        dependencies: { express: '^4.19.0' }
      }),
      'apps/api/src/index.js': 'const key = process.env.API_ONLY_SECRET_KEY;',
      'apps/web/package.json': JSON.stringify({
        name: 'web',
        scripts: { start: 'node server.js' },
        dependencies: { express: '^4.19.0' }
      }),
      'apps/web/server.js': 'const flag = process.env.WEB_ONLY_FLAG;'
    });

    const { facts } = await assembleCandidateFacts({ root, probes: PROBES });
    const api = facts.services.find((entry) => entry.name === 'api');
    const web = facts.services.find((entry) => entry.name === 'web');

    expect(api?.environmentVariables.map((entry) => entry.name)).toContain('API_ONLY_SECRET_KEY');
    expect(api?.environmentVariables.map((entry) => entry.name)).not.toContain('WEB_ONLY_FLAG');
    expect(web?.environmentVariables.map((entry) => entry.name)).toContain('WEB_ONLY_FLAG');
    expect(web?.environmentVariables.map((entry) => entry.name)).not.toContain('API_ONLY_SECRET_KEY');
  });

  it('never links a variable to a dependency it cannot name unambiguously', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({
        name: 'api',
        scripts: { start: 'node index.js' },
        dependencies: { express: '^4.19.0' }
      }),
      // No database dependency exists anywhere in this repository.
      'index.js': 'const url = process.env.DATABASE_URL;'
    });

    const { facts } = await assembleCandidateFacts({ root, probes: PROBES });
    const service = facts.services.find((entry) => entry.name === 'api');
    const variable = service?.environmentVariables.find((entry) => entry.name === 'DATABASE_URL');

    // The schema requires `infra-dependency` to name its supplier, so with nothing to point at the
    // read degrades to configuration: an honest record, never a guessed link.
    expect(variable).toBeDefined();
    expect(variable?.role).toBe('runtime-config');
    expect(variable?.dependencyName).toBeUndefined();
  });

  it('reads Rails ERB environment access from YAML configuration', async () => {
    root = await makeRepo({
      Gemfile: 'gem "rails"\ngem "pg"\ngem "redis"\n',
      'config/database.yml': 'production:\n  url: <%= ENV["DATABASE_URL"] %>\n',
      'config/cable.yml': 'production:\n  url: <%= ENV.fetch("REDIS_URL", "redis://localhost") %>\n'
    });
    const { facts } = await assembleCandidateFacts({
      root,
      probes: [languageManifestProbe]
    });

    expect(facts.services[0]?.environmentVariables).toContainEqual(
      expect.objectContaining({ name: 'DATABASE_URL', role: 'infra-dependency', required: true })
    );
    expect(facts.services[0]?.environmentVariables).toContainEqual(
      expect.objectContaining({ name: 'REDIS_URL', role: 'infra-dependency', required: false })
    );
  });

  it("tells ENV.fetch's default from the enclosing call's next argument, and reads Ruby's || defaults unless they raise", async () => {
    root = await makeRepo({
      Gemfile: 'gem "rails"\n',
      'app/controllers/parcels_controller.rb':
        "Aws::SNS::Client.new.publish(topic_arn: ENV.fetch('PARCEL_TOPIC_ARN'), message: '{}')\nlimit = ENV.fetch('PAGE_SIZE', '20')\nzone = ENV.fetch('TIME_ZONE') { 'UTC' }\n",
      'config/boot.rb':
        "ENV['APP_GEMFILE'] ||= File.expand_path('../Gemfile', __dir__)\nport = ENV['WEB_PORT'] || 3000\n",
      // A fallback that raises is no default: without the variable the app does not start.
      'config/initializers/secrets.rb':
        "key = ENV['PAYMENTS_API_KEY'] || raise('PAYMENTS_API_KEY is missing')\nsigning = ENV.fetch('SIGNING_SECRET') { raise KeyError, 'SIGNING_SECRET' }\nhook = ENV.fetch('HOOK_TOKEN') { |name| fail name }\n"
    });
    const { facts } = await assembleCandidateFacts({ root, probes: [languageManifestProbe] });
    const required = Object.fromEntries(
      (facts.services[0]?.environmentVariables ?? []).map((variable) => [variable.name, variable.required])
    );

    expect(required).toEqual({
      PARCEL_TOPIC_ARN: true,
      PAGE_SIZE: false,
      TIME_ZONE: false,
      APP_GEMFILE: false,
      WEB_PORT: false,
      PAYMENTS_API_KEY: true,
      SIGNING_SECRET: true,
      HOOK_TOKEN: true
    });
    // Required secrets keep their $Secret, as on main.
    expect(
      (facts.services[0]?.environmentVariables ?? [])
        .filter((variable) => variable.role === 'third-party-secret')
        .map((variable) => variable.name)
        .toSorted()
    ).toEqual(['HOOK_TOKEN', 'PAYMENTS_API_KEY', 'SIGNING_SECRET']);
  });

  it("gives each function the reads of its own import graph, or its directory's when an alias hides part of it", async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({ name: 'app', dependencies: { '@aws-sdk/client-sqs': '^3.0.0' } }),
      'src/db.ts': 'export const url = process.env.STP_DB_CONNECTION_STRING;\n',
      'src/api.ts': typedHandler(
        'APIGatewayProxyEventV2',
        "import { url } from './db.js';\nconst queue = process.env.STP_JOBS_URL;"
      ),
      'src/worker.ts': typedHandler('SQSEvent', "import { url } from './db';"),
      'src/report.ts': typedHandler('SQSEvent', "import { url } from '@/db';")
    });

    const { facts } = await assembleCandidateFacts({ root, probes: [manifestProbe, lambdaSourceProbe] });
    const reads = Object.fromEntries(
      facts.services.map((service) => [
        service.name,
        service.environmentVariables.map((variable) => variable.name).toSorted()
      ])
    );

    expect(reads).toEqual({
      api: ['STP_DB_CONNECTION_STRING', 'STP_JOBS_URL'],
      worker: ['STP_DB_CONNECTION_STRING'],
      report: ['STP_DB_CONNECTION_STRING', 'STP_JOBS_URL']
    });
  });

  it('binds an application-named bucket, topic or queue to the one dependency of its kind, and sees presigned uploads', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({
        name: 'files',
        dependencies: {
          '@aws-sdk/client-s3': '^3.0.0',
          '@aws-sdk/client-sns': '^3.0.0',
          '@aws-sdk/client-sqs': '^3.0.0'
        }
      }),
      'functions/upload.ts': [
        "import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';",
        "import { getSignedUrl } from '@aws-sdk/s3-request-presigner';",
        'const command = new PutObjectCommand({ Bucket: process.env.UPLOAD_BUCKET, Key: "k" });',
        'export const handler = async () => getSignedUrl(new S3Client({}), command);',
        ''
      ].join('\n'),
      // The SNS and SQS clients in package.json prove no topic or queue; the publish and send calls do.
      'functions/notify.ts': [
        "import { PublishCommand } from '@aws-sdk/client-sns';",
        "import { SendMessageCommand } from '@aws-sdk/client-sqs';",
        'const topic = process.env.UPLOAD_EVENTS_TOPIC_ARN;',
        'const queue = process.env.RESIZE_QUEUE_URL;',
        // A suffix that names no kind stays configuration.
        'const region = process.env.UPLOAD_BUCKET_REGION;',
        'export const handler = async () => {',
        "  await sns.send(new PublishCommand({ TopicArn: topic, Message: 'resized' }));",
        "  await sqs.send(new SendMessageCommand({ QueueUrl: queue, MessageBody: region ?? '' }));",
        '};',
        ''
      ].join('\n')
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [manifestProbe, lambdaSourceProbe, messagingCallsProbe]
    });
    const byName = Object.fromEntries(facts.services.map((service) => [service.name, service]));
    const roles = (name: string) =>
      Object.fromEntries(
        byName[name]!.environmentVariables.map((variable) => [variable.name, variable.dependencyName ?? variable.role])
      );

    expect(roles('upload')).toEqual({ UPLOAD_BUCKET: 'storageBucket' });
    expect(roles('notify')).toEqual({
      UPLOAD_EVENTS_TOPIC_ARN: 'notificationsTopic',
      RESIZE_QUEUE_URL: 'jobQueue',
      UPLOAD_BUCKET_REGION: 'runtime-config'
    });
    expect(byName.upload!.presignedUploadMethods).toEqual(['PUT']);
    expect(byName.notify!.presignedUploadMethods).toBeUndefined();
  });

  it("reads SvelteKit's $env modules in components", async () => {
    root = await makeRepo({
      'web/package.json': JSON.stringify({
        name: 'web',
        scripts: { dev: 'vite dev', build: 'vite build' },
        devDependencies: { '@sveltejs/kit': '^2.0.0', vite: '^6.0.0' }
      }),
      'web/src/routes/+page.svelte': [
        '<script>',
        "  import { env } from '$env/dynamic/public';",
        "  import { PUBLIC_SITE_NAME, PUBLIC_TITLE as title } from '$env/static/public';",
        '  const api = env.PUBLIC_API_URL;',
        '</script>',
        '<h1>{PUBLIC_SITE_NAME}</h1>',
        ''
      ].join('\n'),
      // Without the import, `env.X` is any object's property.
      'web/src/lib/config.js': 'export const read = (env) => env.PUBLIC_UNRELATED;\n'
    });

    const { facts } = await assembleCandidateFacts({ root, probes: [manifestProbe] });

    expect(facts.services[0]?.environmentVariables.map((variable) => [variable.name, variable.role])).toEqual([
      ['PUBLIC_API_URL', 'build-time'],
      ['PUBLIC_SITE_NAME', 'build-time'],
      ['PUBLIC_TITLE', 'build-time']
    ]);
  });

  it('reads Go settings through a helper that wraps os.Getenv, with its fallback argument', async () => {
    root = await makeRepo({
      'go.mod': 'module example.com/orders\n\ngo 1.26\n\nrequire github.com/redis/go-redis/v9 v9.23.0\n',
      'main.go': [
        'package main',
        '',
        'import (',
        '\t"net/http"',
        '\t"os"',
        ')',
        '',
        'func env(name, fallback string) string {',
        '\tif v := os.Getenv(name); v != "" {',
        '\t\treturn v',
        '\t}',
        '\treturn fallback',
        '}',
        '',
        'func main() {',
        '\t_ = env("REDIS_URL", "redis://localhost:6379")',
        '\t_ = mustEnv("SIGNING_SECRET")',
        '\t_ = http.ListenAndServe(":8080", nil)',
        '}',
        ''
      ].join('\n'),
      // Another file of the package, with a helper of one parameter: no fallback.
      'config.go': [
        'package main',
        '',
        'import "os"',
        '',
        'func mustEnv(key string) string {',
        '\treturn os.Getenv(key)',
        '}',
        ''
      ].join('\n')
    });

    const { facts } = await assembleCandidateFacts({ root, probes: [languageManifestProbe, serverEntrypointProbe] });

    expect(
      facts.services[0]?.environmentVariables.map((variable) => [variable.name, variable.role, variable.required])
    ).toEqual([
      ['REDIS_URL', 'infra-dependency', false],
      ['SIGNING_SECRET', 'third-party-secret', true]
    ]);
  });

  it('withholds a table or bus from its own handler only when the handler writes it back', async () => {
    root = await makeRepo({
      'package.json': JSON.stringify({
        name: 'shop',
        dependencies: { '@aws-sdk/client-dynamodb': '^3.0.0', '@aws-sdk/client-eventbridge': '^3.0.0' }
      }),
      'src/place.ts': [
        "import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';",
        'export const place = (id: string) => new EventBridgeClient({}).send(new PutEventsCommand({',
        "  Entries: [{ EventBusName: process.env.EVENT_BUS_NAME, Source: 'shop', DetailType: 'OrderPlaced', Detail: id }]",
        '}));',
        ''
      ].join('\n'),
      // Reads the table whose stream invokes it: nothing loops.
      'audit/audit.ts': typedHandler(
        'DynamoDBStreamEvent',
        "import { GetCommand } from '@aws-sdk/lib-dynamodb';\nconst read = new GetCommand({ TableName: process.env.ORDERS_TABLE, Key: { id: 'x' } });"
      ),
      // Writes it: every write would invoke it again.
      'rollup/rollup.ts': typedHandler(
        'DynamoDBStreamEvent',
        "import { PutCommand } from '@aws-sdk/lib-dynamodb';\nconst write = new PutCommand({ TableName: process.env.ORDERS_TABLE, Item: { id: 'x' } });"
      ),
      // Handles OrderPlaced and publishes OrderShipped to the same bus.
      'ship/ship.ts': [
        "import type { EventBridgeEvent } from 'aws-lambda';",
        "import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';",
        "export default async (event: EventBridgeEvent<'OrderPlaced', string>) => new EventBridgeClient({}).send(new PutEventsCommand({",
        "  Entries: [{ EventBusName: process.env.EVENT_BUS_NAME, Source: 'shop', DetailType: 'OrderShipped', Detail: event.detail }]",
        '}));',
        ''
      ].join('\n')
    });

    const { facts } = await assembleCandidateFacts({ root, probes: [manifestProbe, lambdaSourceProbe] });
    const wired = Object.fromEntries(
      facts.services.map((service) => [
        service.name,
        service.environmentVariables.flatMap((variable) =>
          variable.role === 'infra-dependency' ? [`${variable.name}=${variable.dependencyName}`] : []
        )
      ])
    );

    expect(wired).toMatchObject({
      audit: ['ORDERS_TABLE=mainTable'],
      rollup: [],
      ship: ['EVENT_BUS_NAME=eventBus']
    });
  });

  it("records the attributes of the items code writes when no request names the table's key", async () => {
    const audit = (item: string) =>
      typedHandler(
        'SQSEvent',
        `import { PutCommand } from '@aws-sdk/lib-dynamodb';\nconst put = new PutCommand({ TableName: process.env.AUDIT_TABLE, Item: ${item} });`
      );
    root = await makeRepo({
      'package.json': JSON.stringify({ name: 'audit', dependencies: { '@aws-sdk/client-dynamodb': '^3.0.0' } }),
      'functions/audit.ts': audit('{ id: String(msg.parcelId), expiresAt: Math.floor(Date.now() / 1000) + 3600 }')
    });
    const table = async () => {
      const { facts } = await assembleCandidateFacts({ root, probes: [manifestProbe, lambdaSourceProbe] });
      const { itemKey, writtenItemAttributes } = facts.dependencies.find(({ kind }) => kind === 'dynamodb')!;
      return { itemKey, writtenItemAttributes };
    };

    // An item does not say which of its attributes is the key.
    expect(await table()).toEqual({ itemKey: undefined, writtenItemAttributes: ['id', 'expiresAt'] });

    await writeFile(
      join(root, 'functions/read.ts'),
      typedHandler(
        'SQSEvent',
        "import { GetCommand } from '@aws-sdk/lib-dynamodb';\nconst get = new GetCommand({ TableName: process.env.AUDIT_TABLE, Key: { id: 'x' } });"
      )
    );
    // A request that names the key settles it.
    expect(await table()).toEqual({ itemKey: { partitionKey: 'id' }, writtenItemAttributes: undefined });
  });
});
