import {
  $Secret,
  LocalScript,
  NextjsWeb,
  RdsEnginePostgres,
  RelationalDatabase,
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
  const web = new NextjsWeb({
    appDirectory: './',
    connectTo: [database],
    environment: {
      BETTER_AUTH_SECRET: $Secret('better-auth-secret'),
    },
  });

  const generatePrismaClient = new LocalScript({
    executeCommand: 'npx prisma generate',
  });
  const migrateDb = new LocalScript({
    executeCommand: 'npx prisma db push --skip-generate',
    connectTo: [database],
  });

  return {
    resources: {
      web,
      database,
    },
    scripts: {
      generatePrismaClient,
      migrateDb,
    },
    hooks: {
      beforeDeploy: [
        {
          scriptName: 'generatePrismaClient',
        },
      ],
      afterDeploy: [
        {
          scriptName: 'migrateDb',
        },
      ],
    },
  };
});
