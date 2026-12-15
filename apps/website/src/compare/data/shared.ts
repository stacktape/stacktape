/** What more than one comparison page shows: Stacktape's file for the app they all deploy, and where AWS's prices are. */

/** A web service, a worker, PostgreSQL and a Valkey node. */
export const STACKTAPE_CONFIG = `import {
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

export const AWS_PRICES = {
  fargate: 'https://aws.amazon.com/fargate/pricing/',
  elb: 'https://aws.amazon.com/elasticloadbalancing/pricing/',
  vpc: 'https://aws.amazon.com/vpc/pricing/',
  rds: 'https://aws.amazon.com/rds/postgresql/pricing/',
  elasticache: 'https://aws.amazon.com/elasticache/pricing/'
};
