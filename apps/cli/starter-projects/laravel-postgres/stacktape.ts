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
        connectTo: [database],
        releaseCommand: 'php artisan migrate --force',
        environment: {
            APP_KEY: $Secret('laravel-app-key'),
            DB_URL: database.connectionString,
        },
    });

    return {
        resources: {
            web,
            database,
        },
    };
});
