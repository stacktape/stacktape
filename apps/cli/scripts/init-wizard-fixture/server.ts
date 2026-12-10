/**
 * The `stacktape init` wizard with a scripted world around it, for browser tests and UI review.
 *
 * The real wizard server and session run here, serving the built `apps/init-ui` bundle, so the page goes through the
 * real handshake, CSRF checks, event stream, recomposition and file writes. Only what lies outside this machine or
 * would spend money is scripted: the scan replays facts recorded from a real repository (`projects/*.json`), with the
 * files it read recorded beside them (`projects/*.files.json`, written into the fixture's repository so the page can
 * show them, with the rest of the recorded tree as empty files), and the
 * coding agent, AWS identity, Stacktape sign-in, price estimate, target check, deploy child and
 * `stacktape connect` answer
 * from the scenario below. Every network request that is not loopback is refused (run with the network guard).
 *
 *   bun --preload scripts/network-guard-preload.ts scripts/init-wizard-fixture/server.ts '<scenario JSON>'
 *
 * The first stdout line is `{"url": "...", "consoleOrigin": "..."}`. Held steps wait for a line on stdin: `scan` finishes a held scan,
 * `deploy` lets a held deploy finish. Closing stdin stops the server.
 */

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { ProjectFacts } from '@stacktape/config-inference/facts';
import type { StackPriceEstimationResponse } from '@stacktape/console-api/anonymous';
import { replayDeploy, type DeployHoldPoint } from './deploy-replay';

export type WizardFixtureScenario = {
  /** A recorded scan in `projects/`, e.g. `saas-starter`. */
  project: string;
  /** Coding agents this machine offers besides "Files only". */
  agents?: Array<'claude-code' | 'codex'>;
  /**
   * `paced` (the default) reads one file after another, about 12 s in all, the way an agent run looks. `instant` reports
   * everything at once, for tests. `held` stays in progress until `scan` arrives on stdin; `fail` ends the way an agent
   * crash does.
   */
  scan?: 'paced' | 'instant' | 'held' | 'fail';
  /** A configuration already in the repository, which makes the wizard write beside it. */
  existingConfig?: boolean;
  /**
   * `rejected` is an expired session of the default profile, `invalid` a key AWS does not know, `denied` one that may
   * not even ask who it is. `held` answers once `aws` arrives on stdin.
   */
  aws?: 'available' | 'no-credentials' | 'rejected' | 'invalid' | 'denied' | 'held';
  account?: 'signed-in' | 'signed-out' | 'no-page-sign-in';
  /** Whether the price API answers. */
  price?: boolean;
  /**
   * `unverified` fails the check; `held` answers once `target` arrives on stdin; `appears` is absent on the first
   * check and there from the second, as when someone else deploys meanwhile.
   */
  target?: 'absent' | 'updateable' | 'blocked' | 'unverified' | 'held' | 'appears';
  /** Why a `blocked` stack is. Defaults to a failed first deploy (`unsafe-status`, `ROLLBACK_COMPLETE`). */
  targetReason?: 'foreign-stack' | 'identity-mismatch' | 'unsafe-status' | 'incomplete-stack-data';
  targetStatus?: string;
  /**
   * `held` stops before the slowest AWS resource (a database, usually) is created, until `deploy` arrives on stdin,
   * then succeeds.
   */
  deploy?: 'succeed' | 'fail' | 'held';
  /** Where the first attempt of a deploy waits, each time until `deploy` arrives on stdin. */
  deployHolds?: DeployHoldPoint[];
  /** A failing deploy already stops while it builds, so nothing is created. */
  failsWhileBuilding?: boolean;
  /** What a failing deploy reports as its result, instead of an app that looks for its database on localhost. */
  deployError?: string;
  /** Whether the deploy logs warnings on the way. */
  deployWarnings?: boolean;
  /** An agent looks into the failed deploy, until `repair` arrives on stdin: it fixes it, or finds nothing to change. */
  repair?: 'fixed' | 'nothing' | 'fails-again';
  /** Whether the deploy has public addresses to show. Defaults to true. */
  publicAddresses?: boolean;
  /**
   * `paced` (the default) plays a first deploy in about half a minute, each AWS resource in its turn; `instant` as
   * fast as the page takes it, for tests. See `deploy-replay.ts`.
   */
  deployPace?: 'paced' | 'instant';
  gitHost?: 'github' | 'gitlab' | 'bitbucket';
  /** The repository already deploys from that host. */
  existingPipeline?: boolean;
  /** What connecting the coding agent to Stacktape does after a successful deploy. */
  agentSetup?: 'succeed' | 'fail' | 'held';
  /** What `stacktape connect` does when the Console is accepted after an account-free deploy. */
  connect?: 'succeed' | 'fail' | 'held';
  /** How signing in to Stacktape goes wrong, or that the account has several organizations. */
  consoleSignIn?: 'denied' | 'expired' | 'network' | 'exchange-failed' | 'organizations';
  /** A project name other than the recorded scan's, e.g. a long one for heavy-data captures. */
  projectName?: string;
  /** What saving a secret from the Deploy step does. */
  secrets?: 'succeed' | 'fail';
  /** What saving pasted AWS keys does; after a success the identity check finds the account. */
  awsKeys?: 'succeed' | 'fail' | 'not-accepted';
  /** Whether Docker answers on this machine (the release command of an SSR site needs it). Defaults to true. */
  docker?: boolean;
  /** Only the `default` profile on this machine, instead of three to switch between. */
  singleProfile?: boolean;
};

// Wrapped rather than top-level awaits: the CLI's TypeScript settings do not allow them in scripts.
const main = async () => {
  const scenario = JSON.parse(process.argv[2] ?? '{}') as WizardFixtureScenario;
  const fixtureDirectory = import.meta.dir;
  const bundle = process.env.STACKTAPE_WIZARD_BUNDLE ?? join(fixtureDirectory, '..', '..', '..', 'init-ui', 'dist');

  const stdinLines = createInterface({ input: process.stdin });
  const waiting = new Map<string, Array<() => void>>();
  // A release that arrives before the step reaches its wait is kept, so a quick test cannot lose it.
  const released = new Set<string>();
  const waitFor = (command: string) =>
    released.delete(command)
      ? Promise.resolve()
      : new Promise<void>((resolve) => waiting.set(command, [...(waiting.get(command) ?? []), resolve]));
  stdinLines.on('line', (line) => {
    const command = line.trim();
    const resolvers = waiting.get(command) ?? [];
    if (resolvers.length === 0) released.add(command);
    for (const resolve of resolvers) resolve();
    waiting.delete(command);
  });

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * AWS list prices for us-east-1 (USD), close to what the real estimator returns, by the product names it uses. Hourly
   * prices become monthly at 730 hours, as the estimator counts them.
   */
  const HOURS = 730;
  const RDS_HOURLY: Readonly<Record<string, number>> = {
    'db.t4g.micro': 0.016,
    'db.t4g.small': 0.032,
    'db.t4g.medium': 0.065,
    'db.t4g.large': 0.129,
    'db.t4g.xlarge': 0.258,
    'db.m7g.large': 0.168,
    'db.m7g.xlarge': 0.336,
    'db.r7g.large': 0.239,
    'db.r7g.xlarge': 0.478,
    'db.m6g.2xlarge': 0.616
  };
  const CACHE_HOURLY: Readonly<Record<string, number>> = {
    'cache.t4g.micro': 0.016,
    'cache.t4g.small': 0.032,
    'cache.t4g.medium': 0.065,
    'cache.m7g.large': 0.158,
    'cache.r7g.large': 0.219
  };
  const EC2_HOURLY: Readonly<Record<string, number>> = { 't3.micro': 0.0104, 't3.small': 0.0208 };
  const PUBLIC_IP_HOURLY = 0.005;
  const GP2_GB_MONTH = 0.115;
  const FARGATE_VCPU_HOURLY = 0.04048;
  const FARGATE_GB_HOURLY = 0.004445;

  type Line = NonNullable<
    StackPriceEstimationResponse['costs']
  >['resourcesBreakdown'][string]['priceInfo']['costBreakdown'][number];
  const flatLine = (name: string, description: string, hourly: number, multiplier = 1, unit = 'Hrs'): Line => ({
    name,
    description,
    priceModel: 'flat',
    pricePerUnit: hourly,
    unit,
    multiplier,
    pricePerMonth: Math.round((unit === 'Hrs' ? hourly * HOURS : hourly) * multiplier * 100) / 100
  });
  const usageLine = (name: string, description: string, pricePerUnit: number, unit: string, multiplier = 1): Line => ({
    name,
    description,
    priceModel: 'pay-per-use',
    pricePerUnit,
    unit,
    multiplier,
    pricePerMonth: false
  });

  /** What one resource costs, line by line, the way the estimator breaks it down. */
  const linesFor = (resource: { type: string; properties?: Record<string, any> }): Line[] | undefined => {
    const properties = resource.properties ?? {};
    switch (resource.type) {
      case 'relational-database': {
        const engine = properties.engine?.properties ?? {};
        const size = engine.primaryInstance?.instanceSize ?? 'db.t4g.micro';
        const copies = engine.primaryInstance?.multiAz === true ? 2 : 1;
        const storage = engine.storage?.initialSize ?? 20;
        const replicas: Array<{ instanceSize?: string }> = Array.isArray(engine.readReplicas)
          ? engine.readReplicas
          : [];
        const publicIp = properties.accessibility?.forceDisablePublicIp !== true;
        const engineType = properties.engine?.type ?? 'postgres';
        return [
          flatLine(
            `RDS-instance-${size}-${engineType}`,
            'Price for database instance',
            RDS_HOURLY[size] ?? 0.1,
            copies
          ),
          ...(publicIp ? [flatLine('EC2-public-ip', 'Price for a public IP address', PUBLIC_IP_HOURLY)] : []),
          flatLine(
            `RDS-gp2-storage-${engineType}`,
            'Price for database storage',
            GP2_GB_MONTH,
            copies * storage,
            'GB-Mo'
          ),
          ...replicas.flatMap((replica) => [
            flatLine(
              `RDS-instance-${replica.instanceSize ?? size}-${engineType}`,
              'Price for database instance',
              RDS_HOURLY[replica.instanceSize ?? size] ?? 0.1
            ),
            ...(publicIp ? [flatLine('EC2-public-ip', 'Price for a public IP address', PUBLIC_IP_HOURLY)] : []),
            flatLine(`RDS-gp2-storage-${engineType}`, 'Price for database storage', GP2_GB_MONTH, storage, 'GB-Mo')
          ])
        ];
      }
      case 'web-service':
      case 'worker-service':
      case 'private-service': {
        const copies = properties.scaling?.minInstances ?? 1;
        const cpu = properties.resources?.cpu ?? 0.25;
        const memory = (properties.resources?.memory ?? 512) / 1024;
        return [
          flatLine('ECS-cpu-AMD64-Linux', 'Price for Fargate vCPUs', FARGATE_VCPU_HOURLY, cpu * copies),
          flatLine('ECS-memory-AMD64-Linux', 'Price for Fargate memory', FARGATE_GB_HOURLY, memory * copies),
          ...(resource.type === 'web-service'
            ? [usageLine('ApiGateway-http-api-requests', 'Price per request', 1, '1M requests')]
            : [])
        ];
      }
      case 'bastion':
        return [
          flatLine('EC2-public-ip', 'Price for a public IP address', PUBLIC_IP_HOURLY),
          flatLine(
            `EC2-instance-${properties.instanceSize ?? 't3.micro'}-Linux`,
            'Price for EC2 instances',
            EC2_HOURLY[properties.instanceSize ?? 't3.micro'] ?? 0.0104
          )
        ];
      case 'redis': {
        const size = properties.engine?.properties?.instanceSize ?? 'cache.t4g.micro';
        const nodes = 1 + (properties.engine?.properties?.numReplicaNodes ?? 0);
        return [
          flatLine(
            `ElastiCache-instance-${size}`,
            'Price for Redis(ElastiCache) instances',
            CACHE_HOURLY[size] ?? 0.05,
            nodes
          )
        ];
      }
      case 'function':
      case 'nextjs-web':
      case 'nuxt-web':
      case 'sveltekit-web':
      case 'astro-web':
      case 'remix-web':
      case 'solidstart-web':
      case 'tanstack-web': {
        const memory = (resource.type === 'function' ? properties.memory : properties.serverLambda?.memory) ?? 1024;
        const edge = properties.useEdgeLambda === true;
        return [
          ...(resource.type === 'function'
            ? []
            : [
                usageLine('S3-storage', 'Price for amount of data stored', 0.023, 'GB-Mo'),
                usageLine('CloudFront-price-per-10000-req', 'Price per 10,000 requests', 0.01, '10K requests')
              ]),
          usageLine(
            edge ? 'Lambda-edge-execution-time' : 'Lambda-execution-time',
            'Price for one second of invocation duration of the function',
            edge ? 0.00005001 : 0.0000166667,
            'Lambda-GB-Second',
            memory / 1024
          ),
          usageLine(
            edge ? 'Lambda-edge-price-per-request' : 'Lambda-price-per-request',
            'Price for each request (invocation)',
            edge ? 0.6 : 0.2,
            '1M requests'
          )
        ];
      }
      case 'hosting-bucket':
        return [
          usageLine('S3-storage', 'Price for amount of data stored', 0.023, 'GB-Mo'),
          usageLine('CloudFront-price-per-10000-req', 'Price per 10,000 requests', 0.01, '10K requests')
        ];
      case 'bucket':
        return [
          usageLine('S3-storage', 'Price for amount of data stored', 0.023, 'GB-Mo'),
          usageLine('S3-put-requests', 'Price for 1000 PUT, COPY, POST, or LIST requests', 0.005, '1K requests'),
          usageLine('S3-get-requests', 'Price for 10000 GET and all other requests', 0.004, '10K requests')
        ];
      case 'efs-filesystem':
        return [usageLine('EFS-storage', 'Price for EFS storage', 0.3, 'GB-Mo')];
      default:
        return undefined;
    }
  };

  /** The device sign-in the stand-in API is waiting on: approved from its `/device` page. */
  const deviceSignIn = { userCode: 'WDJB-MJHT', approved: false };

  /**
   * The Stacktape API's anonymous surface as the wizard uses it: the price estimate, Better Auth's device routes
   * (`/auth/device/*`) and the key exchange. `/device` stands in for the Console's approval page.
   */
  const startPriceApi = async () => {
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;
      const json = (status: number, body: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };

      if (path === '/auth/device/code' && request.method === 'POST') {
        if (scenario.consoleSignIn === 'network') {
          request.socket.destroy();
          return;
        }
        deviceSignIn.approved = false;
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        json(200, {
          device_code: 'fixture-device-code',
          user_code: deviceSignIn.userCode,
          verification_uri: `${origin}/device`,
          verification_uri_complete: `${origin}/device?user_code=${deviceSignIn.userCode}`,
          expires_in: 600,
          interval: 0.2
        });
        return;
      }
      if (path === '/auth/device/token' && request.method === 'POST') {
        if (scenario.consoleSignIn === 'denied' || scenario.consoleSignIn === 'expired') {
          json(400, { error: scenario.consoleSignIn === 'denied' ? 'access_denied' : 'expired_token' });
          return;
        }
        json(
          deviceSignIn.approved ? 200 : 400,
          deviceSignIn.approved ? { access_token: 'fixture-session-token' } : { error: 'authorization_pending' }
        );
        return;
      }
      if (path === '/device') {
        if (request.method === 'POST') deviceSignIn.approved = true;
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(
          deviceSignIn.approved
            ? '<!doctype html><title>Approved</title><p>Approved. Return to the wizard.</p>'
            : `<!doctype html><title>Approve sign-in</title><p>Code: <strong>${url.searchParams.get('user_code') ?? ''}</strong></p>` +
                '<form method="post"><button type="submit">Approve</button></form>'
        );
        return;
      }

      // The client batches concurrent calls into one request: `/a,a,a` with inputs keyed "0", "1", ...
      const procedures = path.slice(1).split(',');
      if (request.method === 'POST' && procedures.length === 1 && procedures[0] === 'exchangeTokenForApiKey') {
        const input = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, Record<string, unknown>>)[
          '0'
        ]!;
        if (input.sessionToken !== 'fixture-session-token') {
          json(200, [{ result: { data: { success: false, error: 'Invalid session.' } } }]);
          return;
        }
        if (scenario.consoleSignIn === 'exchange-failed') {
          json(200, [{ result: { data: { success: false, error: 'You are not a member of any organization.' } } }]);
          return;
        }
        json(200, [
          {
            result: {
              data:
                input.listOrganizationsOnly === true
                  ? {
                      success: true,
                      apiKeys: [],
                      organizations: [
                        { id: 'org_acme', name: 'Acme' },
                        ...(scenario.consoleSignIn === 'organizations'
                          ? [
                              { id: 'org_side', name: 'Northwind Commerce' },
                              { id: 'org_dev', name: "dev's organization" }
                            ]
                          : [])
                      ]
                    }
                  : {
                      success: true,
                      apiKeys: [
                        {
                          id: 'fixture-api-key',
                          createdAt: '2026-10-28T00:00:00.000Z',
                          updatedAt: '2026-10-28T00:00:00.000Z',
                          lastUsed: null,
                          name: 'CLI login',
                          userId: 'user_dev',
                          organizationId: 'org_acme',
                          organizationName: 'Acme'
                        }
                      ]
                    }
            }
          }
        ]);
        return;
      }
      if (
        request.method !== 'POST' ||
        procedures.some((procedure) => procedure !== 'stackPriceEstimation') ||
        scenario.price === false
      ) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end('[]');
        return;
      }
      const inputs = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
        string,
        { stackConfig: string; region: string }
      >;
      const { parse } = await import('yaml');
      const estimateFor = ({ stackConfig, region }: { stackConfig: string; region: string }) => {
        const resources =
          (parse(stackConfig) as { resources?: Record<string, { type: string; properties?: Record<string, any> }> })
            .resources ?? {};
        // The real estimator's shape, product by product, so sizes, copies, a standby, storage and the region all count.
        const regionFactor = region === 'us-east-1' ? 1 : 1.1;
        const resourcesBreakdown: NonNullable<StackPriceEstimationResponse['costs']>['resourcesBreakdown'] = {};
        let flatMonthlyCost = 0;
        for (const [name, resource] of Object.entries(resources)) {
          const lines = (linesFor(resource) ?? [usageLine('Requests', 'Billed per request', 0.4, '1M requests')]).map(
            (line) =>
              typeof line.pricePerMonth === 'number'
                ? { ...line, pricePerMonth: Math.round(line.pricePerMonth * regionFactor * 100) / 100 }
                : line
          );
          const flat =
            Math.round(
              lines.reduce((sum, line) => sum + (typeof line.pricePerMonth === 'number' ? line.pricePerMonth : 0), 0) *
                100
            ) / 100;
          flatMonthlyCost += flat;
          resourcesBreakdown[name] = { priceInfo: { totalMonthlyFlat: flat, incomplete: false, costBreakdown: lines } };
        }
        const estimate: StackPriceEstimationResponse = {
          success: true,
          costs: {
            flatMonthlyCost: Math.round(flatMonthlyCost * 100) / 100,
            incomplete: false,
            unpricedResources: [],
            resourcesBreakdown
          }
        };
        return { result: { data: estimate } };
      };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(procedures.map((_, index) => estimateFor(inputs[String(index)]!))));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('The price API stand-in has no port.');
    return { url: `http://127.0.0.1:${address.port}`, close: () => server.close() };
  };

  const priceApi = await startPriceApi();
  // Read once at module load by the API client, so it is set before anything below imports it.
  process.env.STP_CUSTOM_TRPC_API_ENDPOINT = priceApi.url;

  const { startWizardSession } = await import('../../src/init/server/wizard-session');
  const { createWizardSignInDependencies } = await import('../../src/commands/init/wizard-sign-in');
  const { agentOptions } = await import('../../src/init/run-init');
  const { writeComposedConfig } = await import('../../src/init/write-config');
  const { writePipeline } = await import('../../src/init/cicd/write-pipeline');
  const { deployCommandLine } = await import('../../src/init/deploy/run-deploy');
  const { compileTemplatePreview } = await import('../../src/init/template-preview/compile');
  const { composeConfig } = await import('@stacktape/config-inference/compose');
  const { checkFactsCompleteness, projectFactsSchema } = await import('@stacktape/config-inference/facts');
  const { getStackName } = await import('@stacktape/naming/stacks');
  const { INIT_TARGET_SCHEMA_VERSION } = await import('../../src/init/deploy/stack-expectation');
  const { CONFIG_SCHEMA_PATH } = await import('../../src/config/project-paths');
  const versionJson = (await import('@generated/db-engine-versions/versions.json', { with: { type: 'json' } })).default;

  // Parsed like a submitted scan, so a recording made before a field was added gets that field's default.
  const facts: ProjectFacts = projectFactsSchema.parse(
    JSON.parse(readFileSync(join(fixtureDirectory, 'projects', `${scenario.project}.json`), 'utf8'))
  );
  const projectName = scenario.projectName ?? scenario.project;
  const repositoryRoot = await mkdtemp(join(tmpdir(), `stacktape-wizard-${projectName}-`));
  const repositoryPath = `/home/dev/code/${projectName}`;
  if (scenario.existingConfig === true) {
    await Bun.write(join(repositoryRoot, 'stacktape.yml'), 'resources: {}\n');
  }
  if (scenario.existingPipeline === true && scenario.gitHost !== undefined) {
    const path = {
      github: '.github/workflows/deploy.yml',
      gitlab: '.gitlab-ci.yml',
      bitbucket: 'bitbucket-pipelines.yml'
    };
    await Bun.write(join(repositoryRoot, path[scenario.gitHost]), 'name: Deploy\n');
  }
  /** The files the recorded scan read and cited, from `record-files.ts`. Absent for a project with nothing to show. */
  const recordedFiles = (() => {
    try {
      return JSON.parse(readFileSync(join(fixtureDirectory, 'projects', `${scenario.project}.files.json`), 'utf8')) as {
        timeline: Array<{ kind: string; label: string }>;
        files: Record<string, string[]>;
        /**
         * Files whose real text the session reads, recorded by hand over their masked copy in `files`: the template's
         * own `.env`, which the Deploy step offers to import. Public example values only (`changethis`, `localhost`);
         * the code window still shows them masked.
         */
        localValues?: Record<string, string[]>;
        /** Every file name in the recorded repository, as the tree route lists it. */
        tree?: string[];
      };
    } catch {
      return undefined;
    }
  })();
  const recordedText = { ...recordedFiles?.files, ...recordedFiles?.localValues };
  // The rest of the recorded tree as empty files, so the real tree route draws the real project. The page never shows
  // their text: only files the scan read or cited can be opened.
  for (const path of recordedFiles?.tree ?? []) {
    if (recordedText[path] !== undefined) continue;
    await mkdir(dirname(join(repositoryRoot, path)), { recursive: true });
    await writeFile(join(repositoryRoot, path), '');
  }
  for (const [path, lines] of Object.entries(recordedText)) {
    await mkdir(dirname(join(repositoryRoot, path)), { recursive: true });
    await writeFile(join(repositoryRoot, path), lines.join('\n'));
  }

  const ACCOUNT_ID = '481516234200';
  /** The AWS profiles on this machine: each its own account, as a developer with a work and a personal login has. */
  const PROFILES = [
    {
      name: 'default',
      kind: 'keys',
      region: 'eu-west-1',
      accountId: ACCOUNT_ID,
      accountAlias: 'acme-dev',
      arn: `arn:aws:iam::${ACCOUNT_ID}:user/dev`
    },
    {
      name: 'acme-prod',
      kind: 'sso',
      region: 'us-east-1',
      accountId: '270988120451',
      accountAlias: 'acme-production',
      arn: 'arn:aws:sts::270988120451:assumed-role/AWSReservedSSO_AdministratorAccess_5f3c2a1b/dev@acme.io'
    },
    {
      name: 'personal',
      kind: 'keys',
      accountId: '112233445566',
      arn: 'arn:aws:iam::112233445566:user/sam'
    }
  ] as const;
  const profileNamed = (name: string | undefined) => PROFILES.find((entry) => entry.name === (name ?? 'default'))!;
  const AGENT_VERSIONS = { 'claude-code': '2.1.296 (Claude Code)', codex: 'codex-cli 0.98.0' } as const;
  /** Timeline entries as `toTimelineEntry` labels a Claude Code session's tool calls: the tool, then its path or pattern. */
  const SCAN_TIMELINE: Array<{ kind: string; label: string }> = recordedFiles?.timeline ?? [
    { kind: 'tool', label: 'get_project_brief get_project_brief' },
    { kind: 'tool', label: 'list_dir .' },
    { kind: 'tool', label: 'submit_facts submit_facts' }
  ];
  /**
   * How long each kind of tool call takes in a paced scan, relative to the others: opening a file and reading it is the
   * slow part. Scaled so the whole scan takes `PACED_SCAN_MS`. Reading without an agent is the probe alone, under a
   * second on a real project.
   */
  const PACED_SCAN_MS = 12_000;
  const PACED_PROBE_MS = 700;
  const TOOL_WEIGHTS: Readonly<Record<string, number>> = {
    read_file: 3,
    list_dir: 1.5,
    grep: 2,
    get_project_brief: 2,
    submit_facts: 2.5
  };
  const pacing = (timeline: Array<{ kind: string; label: string }>) => {
    const weights = timeline.map((entry) => TOOL_WEIGHTS[entry.label.split(' ')[0]!] ?? 2);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    return weights.map((weight) => Math.round((weight / total) * PACED_SCAN_MS));
  };

  const agents = agentOptions(
    (scenario.agents ?? ['claude-code']).map((id) => ({
      id,
      executable: `/usr/local/bin/${id === 'claude-code' ? 'claude' : 'codex'}`,
      version: AGENT_VERSIONS[id],
      capabilities: {
        canDisableBuiltInTools: true,
        enforcesTurnLimit: true,
        acceptsSystemPrompt: true,
        emitsStructuredTranscript: true,
        isolatedMcpConfig: true
      }
    })),
    undefined
  );

  let targetChecks = 0;
  let deployAttempts = 0;
  const session = await startWizardSession({
    projectName,
    repositoryPath,
    repositoryRoot,
    ...(scenario.existingConfig === true ? { existingConfig: 'stacktape.yml' } : {}),
    agents: agents.map((agent, index) =>
      index === 0 ? { ...agent, recommended: true } : { ...agent, recommended: undefined }
    ),
    timeline: [],
    start: async (choice, onProgress) => {
      // Files only reads without an agent, so there are no tool calls to report.
      const timeline = choice.agentId === 'none' ? [] : SCAN_TIMELINE;
      const isPaced = (scenario.scan ?? 'paced') === 'paced';
      // Each entry is reported when the agent starts it, then takes its share of the scan.
      const delays = pacing(timeline);
      const report = async (from: number, to: number) => {
        for (let index = from; index < Math.min(to, timeline.length); index += 1) {
          onProgress(timeline[index]!);
          if (isPaced) await sleep(delays[index]!);
        }
      };
      await report(0, 3);
      if (scenario.scan === 'held') await waitFor('scan');
      await report(3, timeline.length);
      if (isPaced && timeline.length === 0) await sleep(PACED_PROBE_MS);
      if (scenario.scan === 'fail') {
        throw new Error('Claude Code exited before it finished (exit code 1): Credit balance is too low.');
      }
      const composition = composeConfig({ facts, projectName, engineVersions: versionJson.rds });
      return { facts, composition, verification: [], completeness: checkFactsCompleteness(facts) };
    },
    write: ({ composition, format, region, contents, replaces }) =>
      writeComposedConfig({
        repositoryRoot,
        composition,
        format,
        ...(region === undefined ? {} : { region }),
        ...(contents === undefined ? {} : { contents }),
        ...(replaces === undefined ? {} : { replaces })
      }),
    configSchemaPath: CONFIG_SCHEMA_PATH,
    // The real offline compile, in a child under Bun with the same network guard: a template needs nothing scripted.
    templatePreview: (request) =>
      compileTemplatePreview(request, {
        command: process.execPath,
        args: [
          '--preload',
          join(fixtureDirectory, '..', 'network-guard-preload.ts'),
          join(fixtureDirectory, '..', '..', 'src', 'init', 'template-preview', 'child.ts')
        ]
      }),
    ...(scenario.project === 'empty'
      ? { nearbyApps: ['web', 'services/api'], nearbyAppKinds: { web: 'Node.js', 'services/api': 'Go' } }
      : {}),
    setSecret: async ({ name }) => {
      await sleep(250);
      return scenario.secrets === 'fail'
        ? {
            ok: false,
            detail: `User: arn:aws:iam::${ACCOUNT_ID}:user/dev is not authorized to perform: secretsmanager:CreateSecret on ${name}.`
          }
        : { ok: true, detail: 'Saved in AWS Secrets Manager.' };
    },
    createAwsProfile: async () => {
      await sleep(250);
      if (scenario.awsKeys === 'fail') return { ok: false, detail: 'Could not write ~/.aws/credentials.' };
      scenario.aws = scenario.awsKeys === 'not-accepted' ? 'invalid' : 'available';
      return { ok: true, profile: 'default', detail: 'Saved as AWS profile default in ~/.aws/credentials.' };
    },
    // A machine without credentials has no AWS files either, so no profiles.
    awsProfiles: async () =>
      (scenario.aws === 'no-credentials' ? [] : scenario.singleProfile === true ? PROFILES.slice(0, 1) : PROFILES).map(
        ({ name, kind, ...rest }) => ({
          name,
          kind,
          ...('region' in rest ? { region: rest.region } : {})
        })
      ),
    dockerAvailable: async () => scenario.docker !== false,
    awsIdentity: async ({ profile }) => {
      await sleep(150);
      if (scenario.aws === 'held') await waitFor('aws');
      if (scenario.aws === 'no-credentials') {
        return { available: false, reason: 'no-credentials', detail: 'No AWS credentials were found on this machine.' };
      }
      // Only the default profile's session expired; another profile still works.
      if (scenario.aws === 'rejected' && (profile === undefined || profile === 'default')) {
        return {
          available: false,
          reason: 'rejected',
          detail: 'The security token included in the request is expired.',
          profile: 'default'
        };
      }
      if (
        (scenario.aws === 'invalid' || scenario.aws === 'denied') &&
        (profile === undefined || profile === 'default')
      ) {
        return {
          available: false,
          reason: 'rejected',
          detail:
            scenario.aws === 'invalid'
              ? 'The security token included in the request is invalid.'
              : `User: arn:aws:iam::${ACCOUNT_ID}:user/dev is not authorized to perform: sts:GetCallerIdentity with an explicit deny in a service control policy.`,
          profile: 'default'
        };
      }
      const picked = profileNamed(profile);
      return {
        available: true,
        accountId: picked.accountId,
        arn: picked.arn,
        region: 'eu-west-1',
        profile: picked.name,
        ...('accountAlias' in picked ? { accountAlias: picked.accountAlias } : {})
      };
    },
    stacktapeAccount: async () => {
      await sleep(150);
      return scenario.account === 'signed-out' || scenario.account === 'no-page-sign-in'
        ? { signedIn: false, detail: 'This machine is not signed in to Stacktape.' }
        : { signedIn: true, detail: 'Signed in.', email: 'dev@acme.io', organization: 'Acme' };
    },
    connectConsole: async () => {
      // Long enough to see "Connecting…"; the real one waits for a CloudFormation stack.
      await sleep(1200);
      if (scenario.connect === 'held') await waitFor('connect');
      return scenario.connect === 'fail'
        ? {
            ok: false,
            detail: 'User: arn:aws:iam::481516234200:user/dev is not authorized to perform: cloudformation:CreateStack.'
          }
        : { ok: true, detail: `Connected AWS account ${ACCOUNT_ID} to Acme.` };
    },
    ...(scenario.account === 'no-page-sign-in'
      ? {}
      : {
          // The real device sign-in and key exchange, against the stand-in API above; only saving is scripted.
          signIn: createWizardSignInDependencies({
            saveApiKey: async () => {
              scenario.account = 'signed-in';
            }
          })
        }),
    ...(scenario.gitHost === undefined
      ? {}
      : {
          gitHost: scenario.gitHost,
          writePipeline: async ({ configFile, stage, region }) => {
            const written = await writePipeline({
              repositoryRoot,
              host: scenario.gitHost!,
              inputs: { configPath: configFile.filename, stage, region, projectName, cliVersion: '4.0.0' }
            });
            return {
              filename: written.filename,
              host: written.host,
              authSummary: written.authSummary,
              requiredSecrets: written.requiredSecrets
            };
          }
        }),
    codingAgentSetup: {
      describe: (agentId) =>
        agentId === 'claude-code' || agentId === 'codex'
          ? {
              label: agentId === 'claude-code' ? 'Claude Code' : 'Codex',
              command: `stacktape mcp:add --codingAgents ${agentId}`
            }
          : undefined,
      setUp: async () => {
        await sleep(300);
        if (scenario.agentSetup === 'held') await waitFor('agent');
        return scenario.agentSetup === 'fail'
          ? {
              ok: false,
              detail:
                'Claude Code refused the change: ~/.claude.json is not valid JSON. To set it up by hand: claude mcp add stacktape -- stacktape mcp'
            }
          : { ok: true, detail: 'Restart Claude Code so it loads the Stacktape tools.' };
      }
    },
    inspectDeployTarget: async ({ stage, region, profile }) => {
      await sleep(250);
      targetChecks += 1;
      if (scenario.target === 'held') await waitFor('target');
      if (scenario.target === 'unverified') return undefined;
      const identity = {
        schemaVersion: INIT_TARGET_SCHEMA_VERSION,
        accountId: profileNamed(profile).accountId,
        stackName: getStackName(projectName, stage),
        projectName,
        stage,
        region,
        configSha256: 'fixture'
      };
      if (scenario.target === 'updateable' || (scenario.target === 'appears' && targetChecks > 1)) {
        return {
          ...identity,
          status: 'updateable',
          stackId: `arn:aws:cloudformation:${region}:${identity.accountId}:stack/${identity.stackName}/0b6f7a10-5d2e-11f1-9c1e-0a1b2c3d4e5f`,
          stackStatus: 'UPDATE_COMPLETE'
        };
      }
      if (scenario.target === 'blocked') {
        return {
          ...identity,
          status: 'blocked',
          reason: scenario.targetReason ?? 'unsafe-status',
          stackStatus: scenario.targetStatus ?? 'ROLLBACK_COMPLETE'
        };
      }
      return { ...identity, status: 'absent' };
    },
    deploy: async ({ configFile, stage, region, profile, onEvent, onCommand }) => {
      // Signed out, the deploy runs on AWS credentials alone and gets AWS addresses, not Stacktape default domains.
      const accountFree = scenario.account === 'signed-out' || scenario.account === 'no-page-sign-in';
      onCommand(
        deployCommandLine({
          repositoryRoot,
          configPath: configFile.filename,
          stage,
          region,
          projectName,
          ...(profile === undefined ? {} : { profile })
        })
      );
      const resources = Object.entries(
        composeConfig({ facts, projectName, engineVersions: versionJson.rds }).config.resources
      );
      const resourceNames = resources.map(([name]) => name);
      // The app container is what fails to start; the bucket or database beside it never does.
      const failedResource =
        resources.find(([, resource]) => /^(web-service|worker-service|[a-z-]+-web)$/.test(resource.type))?.[0] ??
        resourceNames[0]!;
      deployAttempts += 1;
      // A repaired deploy works the second time.
      const outcome =
        scenario.deploy === 'fail' && scenario.repair === 'fixed' && deployAttempts > 1
          ? 'succeed'
          : (scenario.deploy ?? 'succeed');
      const result = await replayDeploy({
        resources: resources.map(([name, resource]) => [name, resource.type]),
        accountId: ACCOUNT_ID,
        accountFree,
        pace: scenario.deployPace ?? 'paced',
        outcome,
        ...(deployAttempts === 1 && scenario.deployHolds !== undefined ? { holds: scenario.deployHolds } : {}),
        ...(scenario.failsWhileBuilding === true ? { failsWhileBuilding: true } : {}),
        ...(scenario.target === 'updateable' ? { updates: true } : {}),
        ...(scenario.deployWarnings === true ? { warnings: true } : {}),
        failedResource,
        failureMessage: {
          log: `Service ${failedResource} failed to start\n\nEssential container in task exited (exit code 1). Last lines it printed:\n  Error: connect ECONNREFUSED 127.0.0.1:5432\n      at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)\n  Server exited with code 1`,
          // The result message the CLI emits for a container that cannot start: the CloudFormation summary with the
          // container's exit and its last log lines.
          result:
            scenario.deployError ??
            `Stack action create failed.\n\n1. ${failedResource}\n   Service ${failedResource} failed to start\n\n   Exited with code 1 (Essential container in task exited)\n\n   Last logs before exit:\n     12:00:01 Error: connect ECONNREFUSED 127.0.0.1:5432\n     12:00:01     at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)\n`
        },
        release: () => waitFor('deploy'),
        emit: onEvent
      });
      return {
        ok: result.ok,
        code: result.code,
        message: result.message,
        // One address per public resource, as the CLI reads them from the deployed stack.
        ...(result.ok && scenario.publicAddresses !== false
          ? {
              urls: resources
                .filter(([, resource]) => /^(web-service|hosting-bucket|[a-z-]+-web)$/.test(resource.type))
                .map(([resourceName], index) => ({
                  resourceName,
                  url: accountFree
                    ? `https://${['d3k9x2a7b1c4qe', 'd1f6m0zr8t5wyb', 'd2p4h7ns3c9kvu'][index % 3]}.cloudfront.net`
                    : `https://${projectName}-dev-${['7f3a9c', '2b81e4', 'c05d17'][index % 3]}.stacktape-app.com`
                }))
            }
          : {})
      };
    },
    ...(scenario.repair === undefined
      ? {}
      : {
          repair: async ({ facts: current, decisions, preferences }) => {
            await waitFor('repair');
            const composition = composeConfig({
              facts: current,
              projectName,
              // Any change the page can name will do: bigger instances.
              preferences: scenario.repair === 'nothing' ? preferences : { ...preferences, capacity: 'performance' },
              decisions,
              engineVersions: versionJson.rds
            });
            return { facts: current, composition, changed: scenario.repair !== 'nothing' };
          }
        }),
    staticRoot: bundle
  });

  // The stand-in API also serves the stand-in Console device page, which the sign-in opens in a new tab.
  console.log(JSON.stringify({ url: session.server.url, consoleOrigin: priceApi.url }));

  const shutDown = async () => {
    await session.close();
    priceApi.close();
    await rm(repositoryRoot, { recursive: true, force: true });
    process.exit(0);
  };
  stdinLines.on('close', () => void shutDown());
  process.on('SIGTERM', () => void shutDown());
  process.on('SIGINT', () => void shutDown());
};

void main();
