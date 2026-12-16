import {
  $Secret,
  DockerfilePackaging,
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
  const web = new WebService({
    packaging: new DockerfilePackaging({
      buildContextPath: './',
    }),
    resources: {
      cpu: 0.25,
      memory: 512,
    },
    cors: {
      enabled: true,
    },
    connectTo: [database],
    releaseCommand: 'bin/rails db:migrate',
    environment: {
      SECRET_KEY_BASE: $Secret('secret-key-base'),
      DATABASE_URL: database.connectionString,
    },
  });

  return {
    resources: {
      web,
      database,
    },
  };
});
