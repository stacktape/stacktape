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
  const api = new WebService({
    packaging: new DockerfilePackaging({
      buildContextPath: './',
    }),
    resources: {
      cpu: 0.5,
      memory: 1024,
    },
    cors: {
      enabled: true,
    },
    connectTo: [database],
    environment: {
      SPRING_DATASOURCE_URL: database.jdbcConnectionString,
    },
  });

  return {
    resources: {
      api,
      database,
    },
  };
});
