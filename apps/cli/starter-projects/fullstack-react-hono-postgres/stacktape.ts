import {
  $Secret,
  HostingBucket,
  JsBundleImagePackaging,
  LocalScript,
  RdsEnginePostgres,
  RelationalDatabase,
  WebService,
  defineConfig,
} from '../../__release-npm';

export default defineConfig(() => {
  const database = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database.password'),
    },
    engine: new RdsEnginePostgres({
      version: '18',
      primaryInstance: {
        instanceSize: 'db.t4g.micro',
      },
    }),
  });
  const api = new WebService({
    packaging: new JsBundleImagePackaging({
      entryfilePath: './api/src/index.ts',
    }),
    resources: {
      cpu: 0.25,
      memory: 512,
    },
    connectTo: [database],
  });
  const web = new HostingBucket({
    uploadDirectoryPath: './web/dist',
    hostingContentType: 'single-page-app',
    injectEnvironment: {
      API_URL: api.url,
    },
  });

  const buildWeb = new LocalScript({
    executeCommand: 'npm run build',
  });
  const migrateDatabase = new LocalScript({
    executeCommand: 'npm run db:migrate',
    connectTo: [database],
  });

  return {
    resources: {
      web,
      api,
      database,
    },
    scripts: {
      buildWeb,
      migrateDatabase,
    },
    hooks: {
      beforeDeploy: [
        {
          scriptName: 'buildWeb',
        },
      ],
      afterDeploy: [
        {
          scriptName: 'migrateDatabase',
        },
      ],
    },
  };
});
