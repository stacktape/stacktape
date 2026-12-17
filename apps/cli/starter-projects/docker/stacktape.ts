import {
  $Secret,
  PrebuiltImagePackaging,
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
  const app = new WebService({
    packaging: new PrebuiltImagePackaging({
      image: 'metabase/metabase:latest',
    }),
    resources: {
      cpu: 1,
      memory: 2048,
    },
    connectTo: [database],
    environment: {
      MB_JETTY_PORT: '3000',
      MB_DB_TYPE: 'postgres',
      MB_DB_HOST: database.host,
      MB_DB_PORT: database.port,
      MB_DB_DBNAME: database.dbName,
      MB_DB_USER: 'db_master_user',
      MB_DB_PASS: $Secret('database.password'),
    },
  });

  return {
    resources: {
      app,
      database,
    },
  };
});
