import { describe, expect, it } from 'bun:test';
import type { WizardState } from '../session';
import { buildOf, originOf, shortOrigin } from './review-origin';

type Resource = { type: string; properties: Record<string, unknown> };
type Citation = { file: string; line: number; quote: string };

const database: Resource = { type: 'relational-database', properties: {} };
const container = (packaging: unknown, type = 'web-service'): Resource => ({ type, properties: { packaging } });

type Service = NonNullable<WizardState['facts']>['services'][number];

const stateWith = (
  resources: Record<string, Resource>,
  evidence: Record<string, Citation[]>,
  { service, isEdited = false }: { service?: Pick<Service, 'name' | 'framework' | 'evidence'>; isEdited?: boolean } = {}
): WizardState => ({
  phase: 'reviewing',
  projectName: 'shop',
  timeline: [],
  answers: {},
  facts: {
    services:
      service === undefined
        ? []
        : [
            {
              path: '.',
              language: 'TypeScript',
              exposesHttp: true,
              executionModel: 'long-running',
              source: 'agent',
              ...service
            }
          ],
    dependencies: [],
    existingDeployments: [],
    decisions: []
  },
  composition: {
    resources,
    provenance: Object.fromEntries(
      Object.entries(evidence).map(([name, entries]) => [name, { reason: `Why ${name}.`, evidence: entries }])
    ),
    gaps: [],
    unsetSettings: [],
    deployable: true
  },
  ...(isEdited ? { configEdit: { yaml: '' } } : {})
});

const at = (file: string, quote = 'x', line = 3): Citation => ({ file, quote, line });

describe('where a resource was found', () => {
  it.each([
    [['package.json', 'docker-compose.yml', '.env.example'], { text: 'from', code: 'docker-compose.yml' }],
    [['go.mod', 'compose.prod.yaml'], { text: 'from', code: 'compose.prod.yaml' }],
    [['compose.yml', 'lib/db.ts'], { text: 'used in', code: 'lib/db.ts' }],
    [['package.json', '.env.example'], { text: 'found in', code: 'package.json' }],
    [['.env.example'], { text: 'found in', code: '.env.example' }],
    [['prisma/schema.prisma', '.env'], { text: 'found in', code: 'prisma/schema.prisma' }],
    [['apps/api/internal/platform/storage/client.go'], { text: 'used in', code: '…/storage/client.go' }]
  ])('%j', (files, phrase) => {
    const state = stateWith({ db: database }, { db: files.map((file) => at(file)) });
    expect(shortOrigin(state, 'db', database)).toEqual(phrase);
  });

  it('cites the same line, without the loose end of a quote that leaves its value out', () => {
    const state = stateWith({ db: database }, { db: [at('.env.example', 'POSTGRES_URL=')] });
    expect(originOf(state, 'db', database)).toEqual({
      reason: 'Why db.',
      short: { text: 'found in', code: '.env.example' },
      citation: { file: '.env.example', line: 3, quote: 'POSTGRES_URL' }
    });
  });

  it('says that Stacktape added what nothing in the project asks for, and cites no line for it', () => {
    const bastion: Resource = { type: 'bastion', properties: {} };
    const state = stateWith({ bastion }, { bastion: [at('go.mod', 'pgx')] });
    expect(originOf(state, 'bastion', bastion)).toEqual({
      short: { text: 'added by Stacktape' },
      reason: 'Why bastion.'
    });
  });

  it('claims nothing the analysis said for a resource written or changed by hand', () => {
    const cache: Resource = { type: 'redis', properties: {} };
    const edited = stateWith({ store: database }, { store: [at('lib/db.ts')] }, { isEdited: true });
    expect(originOf(edited, 'cache', cache)).toEqual({ short: { text: 'added in your config' } });
    expect(originOf(edited, 'store', cache)).toEqual({ short: { text: 'added in your config' } });
    // While the analysis runs there is no composition to cite.
    expect(originOf({} as WizardState, 'cache', cache)).toEqual({});
  });

  it('shows a service by its framework rather than by its start script', () => {
    const app: Resource = { type: 'nextjs-web', properties: { appDirectory: '.' } };
    const state = stateWith(
      { app },
      { app: [at('package.json', '"start":', 6)] },
      {
        service: { name: 'app', framework: 'nextjs', evidence: [at('package.json', '"next"', 27)] }
      }
    );
    expect(originOf(state, 'app', app).citation).toEqual({ file: 'package.json', line: 27, quote: '"next"' });
  });
});

describe('how the code of a resource is built', () => {
  it.each<[string, Resource, string | undefined, RegExp]>([
    [
      'a framework site',
      { type: 'nextjs-web', properties: { appDirectory: 'apps/web' } },
      'apps/web/',
      /^Built from `apps\/web\/` and uploaded automatically on every deploy\. No Dockerfile needed\.$/
    ],
    [
      'a project of one app',
      container({ type: 'buildpack', properties: { sourceDirectoryPath: '.' } }),
      undefined,
      /^Built from your project folder .*No Dockerfile needed\.$/
    ],
    [
      'a folder of a repository',
      container({ type: 'buildpack', properties: { sourceDirectoryPath: './apps/api/' } }),
      'apps/api/',
      /^Built from `apps\/api\/`/
    ],
    [
      'a JavaScript entry file',
      container({ type: 'js-bundle', properties: { entryfilePath: 'web/src/server.js' } }),
      'web/src/server.js',
      /^Built from `web\/src\/server\.js`.*No Dockerfile needed\.$/
    ],
    [
      'a Python function',
      container({ type: 'buildpack', properties: { entryfilePath: 'jobs/clean.py' } }, 'function'),
      'jobs/clean.py',
      /^Built from `jobs\/clean\.py`/
    ],
    [
      "the project's own Dockerfile",
      container({
        type: 'dockerfile',
        properties: { buildContextPath: 'api', dockerfilePath: 'docker/prod.Dockerfile' }
      }),
      'api/docker/prod.Dockerfile',
      /^Built with your `api\/docker\/prod\.Dockerfile`/
    ],
    [
      'a published image',
      container({ type: 'prebuilt-image', properties: { image: 'ghcr.io/acme/api:3' } }),
      'ghcr.io/acme/api:3',
      /There is nothing to build\.$/
    ],
    [
      'a package the project builds itself',
      container({ type: 'custom-artifact', properties: { packagePath: 'out/handler.zip' } }, 'function'),
      'out/handler.zip',
      /Build it before you deploy\.$/
    ],
    [
      'a site that is built',
      {
        type: 'hosting-bucket',
        properties: {
          uploadDirectoryPath: 'frontend/dist',
          build: { command: 'bun run build', workingDirectory: 'frontend' }
        }
      },
      'frontend/',
      /runs `bun run build` in `frontend\/` and uploads `frontend\/dist\/`\.$/
    ],
    [
      'a site of plain files',
      { type: 'hosting-bucket', properties: { uploadDirectoryPath: 'public' } },
      'public/',
      /^Stacktape uploads the files in `public\/` on every deploy\. There is nothing to build\.$/
    ]
  ])('%s', (_, resource, code, about) => {
    const build = buildOf(resource)!;
    expect(build.short.code).toBe(code as string);
    expect(build.about).toMatch(about);
    if (/Dockerfile`|image/.test(build.about)) expect(build.about).not.toContain('No Dockerfile needed');
  });

  it("reads a job's packaging from its container", () => {
    const job: Resource = {
      type: 'batch-job',
      properties: { container: { packaging: { type: 'js-bundle', properties: { entryfilePath: 'jobs/a.ts' } } } }
    };
    expect(buildOf(job)?.short).toEqual({ text: 'built from', code: 'jobs/a.ts' });
  });

  it('says nothing for a resource that runs no code, or is packaged in a way it does not know', () => {
    expect(buildOf(database)).toBeUndefined();
    expect(buildOf(container({ type: 'something-new', properties: {} }))).toBeUndefined();
  });
});
