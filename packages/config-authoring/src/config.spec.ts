import { describe, expect, test } from 'bun:test';
import * as authoringExports from './index.js';
import {
  $CfFormat,
  $Secret,
  Alarm,
  Bucket,
  cfnResource,
  cfnResourceUnchecked,
  CustomResourceDefinition,
  CustomResourceInstance,
  defineConfig,
  EdgeLambdaFunction,
  HttpApiGateway,
  HttpApiIntegration,
  LambdaFunction,
  LambdaErrorRateTrigger,
  LambdaS3FilesMount,
  LocalScript,
  PrebuiltImagePackaging,
  RdsEnginePostgres,
  RelationalDatabase,
  StateMachine,
  ValkeyServerlessEngine,
  WebService
} from './index.js';
import { getAtt, ref, sub } from './index.js';
import { compileAuthoringConfig, getConfigSettings } from './config.js';
import {
  getResourceByType,
  RESOURCES_CONVERTIBLE_TO_CLASSES,
  type ResourceClassName,
  type ResourceDefinition
} from './class-config.js';
import { CONFIG_CLASSES } from '../generated/config-classes.js';
import * as resourceClasses from './resources.js';
import * as typePropertyClasses from './type-properties.js';
import { AuroraServerlessV2EnginePostgresql } from './type-properties.js';

describe('CloudFormation authoring helpers', () => {
  test('return the plain objects emitted in a CloudFormation template', () => {
    expect(ref('UploadsBucket')).toEqual({ Ref: 'UploadsBucket' });
    expect(getAtt('UploadsBucket', 'Arn')).toEqual({ 'Fn::GetAtt': ['UploadsBucket', 'Arn'] });
    expect(sub('arn:aws:s3:::${Bucket}', { Bucket: ref('UploadsBucket') })).toEqual({
      'Fn::Sub': ['arn:aws:s3:::${Bucket}', { Bucket: { Ref: 'UploadsBucket' } }]
    });

    expect(cfnResource('AWS::S3::Bucket', { BucketName: 'uploads' })).toEqual({
      Type: 'AWS::S3::Bucket',
      Properties: { BucketName: 'uploads' }
    });
    expect(cfnResourceUnchecked('Example::Service::Resource')).toEqual({
      Type: 'Example::Service::Resource'
    });
  });
});

const getTransformedResourceOverrides = (overrides: Record<string, Record<string, unknown>>) => {
  const resource = new RelationalDatabase({
    credentials: { masterUserName: 'x', masterUserPassword: 'y' },
    engine: new AuroraServerlessV2EnginePostgresql({
      dbName: 'a',
      version: '15.10',
      minCapacity: 0.5,
      maxCapacity: 2
    }),
    overrides
  });
  const { config } = defineConfig(() => ({
    resources: {
      auroraPostgresDatabase: resource
    }
  }))({
    projectName: 'p',
    stage: 'staging',
    region: 'us-east-1',
    cliArgs: {},
    command: 'deploy',
    awsProfile: '',
    user: { id: '', name: '', email: '' }
  });

  return (config.resources.auroraPostgresDatabase as { overrides: Record<string, Record<string, unknown>> }).overrides;
};

describe('class config overrides transformation', () => {
  test('preserves dotted keys in map-like override values', () => {
    const overrides = getTransformedResourceOverrides({
      auroraDbInstanceParameterGroup: {
        Parameters: {
          'rds.allowed_extensions': '*'
        }
      }
    });

    const [logicalOverrideValue] = Object.values(overrides);
    expect(logicalOverrideValue?.Parameters).toEqual({ 'rds.allowed_extensions': '*' });
    expect(logicalOverrideValue?.['Parameters.rds.allowed_extensions']).toBeUndefined();
  });

  test('preserves non-path-safe keys in map-like override values', () => {
    const overrides = getTransformedResourceOverrides({
      auroraDbInstanceParameterGroup: {
        Parameters: {
          'notify-keyspace-events': 'AKE'
        }
      }
    });

    const [logicalOverrideValue] = Object.values(overrides);
    expect(logicalOverrideValue?.Parameters).toEqual({ 'notify-keyspace-events': 'AKE' });
    expect(logicalOverrideValue?.['Parameters.notify-keyspace-events']).toBeUndefined();
  });

  test('still flattens regular nested override objects', () => {
    const overrides = getTransformedResourceOverrides({
      dbSecurityGroup: {
        SecurityGroupIngress: {
          0: {
            Description: 'hello'
          }
        }
      }
    });

    const [logicalOverrideValue] = Object.values(overrides);
    expect(logicalOverrideValue?.['SecurityGroupIngress.0.Description']).toBe('hello');
  });
});

describe('TypeScript authoring compilation', () => {
  test('returns serializable config and executable transforms from one compilation', () => {
    const finalTransform = <Template extends { Resources: Record<string, unknown> }>(template: Template): Template =>
      template;
    const compiled = defineConfig(() => {
      const uploads = new Bucket({
        transforms: {
          bucket: (properties) => ({ ...properties, VersioningConfiguration: { Status: 'Enabled' } })
        }
      });
      return { resources: { uploads }, finalTransform };
    })({
      projectName: 'p',
      stage: 'test',
      region: 'eu-west-1',
      cliArgs: {},
      command: 'synth',
      awsProfile: ''
    });

    expect(compiled).toMatchObject({ format: 'stacktape-compiled-config', version: 1 });
    expect(compiled.config.resources.uploads).not.toHaveProperty('transforms');
    const [bucketTransform] = Object.values(compiled.transforms);
    expect(bucketTransform).toBeFunction();
    if (!bucketTransform) {
      throw new Error('Expected the bucket transform to be compiled.');
    }
    expect(bucketTransform({ BucketName: 'uploads' })).toEqual({
      BucketName: 'uploads',
      VersioningConfiguration: { Status: 'Enabled' }
    });
    expect(compiled.finalTransform).toBe(finalTransform);
  });

  test('rejects registering one resource instance under two names', () => {
    const uploads = new Bucket({});
    const config = defineConfig(() => ({ resources: { uploads, duplicate: uploads } }));

    expect(() =>
      config({
        projectName: 'p',
        stage: 'test',
        region: 'eu-west-1',
        cliArgs: {},
        command: 'synth',
        awsProfile: ''
      })
    ).toThrow('cannot be registered as both "uploads" and "duplicate"');
  });

  test('resolves direct resource and parameter references from the returned resource keys', () => {
    const api = new HttpApiGateway({});
    const database = new RelationalDatabase({
      credentials: { masterUserName: 'app', masterUserPassword: 'secret' },
      engine: { type: 'postgres', properties: { version: '16.6', primaryInstance: { instanceSize: 'db.t4g.micro' } } }
    });
    const handler = new LambdaFunction({
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/handler.ts' } },
      connectTo: [database],
      environment: { DATABASE_URL: database.connectionString },
      events: [
        {
          type: 'http-api-gateway',
          properties: { httpApiGatewayName: api, method: 'GET', path: '/' }
        }
      ]
    });
    const workflow = new StateMachine({
      definition: { StartAt: 'Done', States: { Done: { Type: 'Succeed' } } },
      connectTo: [handler]
    });

    const { config } = defineConfig(() => ({ resources: { api, database, handler, workflow } }))({
      projectName: 'p',
      stage: 'test',
      region: 'eu-west-1',
      cliArgs: {},
      command: 'synth',
      awsProfile: ''
    });
    const handlerProperties = config.resources.handler!.properties as Record<string, unknown>;
    const workflowProperties = config.resources.workflow!.properties as Record<string, unknown>;

    expect(handlerProperties.connectTo).toEqual(['database']);
    expect(handlerProperties.environment).toEqual([
      { name: 'DATABASE_URL', value: "$ResourceParam('database','connectionString')" }
    ]);
    expect(handlerProperties.events).toMatchObject([{ properties: { httpApiGatewayName: 'api' } }]);
    expect(workflowProperties.connectTo).toEqual(['handler']);
  });

  test('transforms a container secrets map without resolving its directives', () => {
    const api = new WebService({
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/server.ts' } },
      resources: { cpu: 0.25, memory: 512 },
      secrets: {
        API_TOKEN: "$SsmParam('/my-app/test/api-token')",
        ROTATING_KEY: "$Secret('rotating-key.value')"
      }
    });

    const { config } = compileAuthoringConfig({ resources: { api } });
    const apiProperties = config.resources.api!.properties as Record<string, unknown>;
    expect(apiProperties.secrets).toEqual([
      { name: 'API_TOKEN', valueFrom: "$SsmParam('/my-app/test/api-token')" },
      { name: 'ROTATING_KEY', valueFrom: "$Secret('rotating-key.value')" }
    ]);
  });

  test('compiles typed helper classes to the same plain configuration shape', () => {
    const api = new HttpApiGateway({});
    const uploads = new Bucket({});
    const integration = new HttpApiIntegration({ httpApiGatewayName: api, method: 'POST', path: '/upload' });
    const mount = new LambdaS3FilesMount({
      accessPointArn: 'arn:aws:s3files:us-east-1:111111111111:fs/fs-abc/ap-abc',
      mountPath: '/mnt/data'
    });
    const handler = new LambdaFunction({
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/handler.ts' } },
      events: [integration],
      volumeMounts: [mount],
      alarms: [
        new Alarm({
          trigger: new LambdaErrorRateTrigger({ thresholdPercent: 5 }),
          includeInHistory: false,
          description: 'Handler errors'
        })
      ]
    });
    const seed = new LocalScript({ executeCommand: 'bun run seed.ts', connectTo: [uploads] });

    const { config } = compileAuthoringConfig({ resources: { api, handler, uploads }, scripts: { seed } });
    const handlerProperties = config.resources.handler!.properties as Record<string, unknown>;

    expect(handlerProperties.events).toEqual([
      {
        type: 'http-api-gateway',
        properties: { httpApiGatewayName: 'api', method: 'POST', path: '/upload' }
      }
    ]);
    expect(handlerProperties.volumeMounts).toEqual([
      {
        type: 's3files',
        properties: {
          accessPointArn: 'arn:aws:s3files:us-east-1:111111111111:fs/fs-abc/ap-abc',
          mountPath: '/mnt/data'
        }
      }
    ]);
    expect(handlerProperties.alarms).toEqual([
      {
        trigger: { type: 'lambda-error-rate', properties: { thresholdPercent: 5 } },
        includeInHistory: false,
        description: 'Handler errors'
      }
    ]);
    expect(config.scripts!.seed!.properties.connectTo).toEqual(['uploads']);
  });

  test('rejects references to resources omitted from the returned resources object', () => {
    const database = new RelationalDatabase({
      credentials: { masterUserName: 'app', masterUserPassword: 'secret' },
      engine: { type: 'postgres', properties: { version: '16.6', primaryInstance: { instanceSize: 'db.t4g.micro' } } }
    });
    const handler = new LambdaFunction({
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/handler.ts' } },
      environment: { DATABASE_URL: database.connectionString }
    });
    const config = defineConfig(() => ({ resources: { handler } }));

    expect(() =>
      config({
        projectName: 'p',
        stage: 'test',
        region: 'eu-west-1',
        cliArgs: {},
        command: 'synth',
        awsProfile: ''
      })
    ).toThrow('referenced but is not registered in the returned `resources` object');
  });

  test('fails clearly when a parameter reference is interpolated before compilation', () => {
    const database = new RelationalDatabase({
      credentials: { masterUserName: 'app', masterUserPassword: 'secret' },
      engine: { type: 'postgres', properties: { version: '16.6', primaryInstance: { instanceSize: 'db.t4g.micro' } } }
    });

    expect(() => `${database.connectionString}`).toThrow('put it into a longer string with `$CfFormat(');
  });

  test('does not retain a resource name between independent compilations', () => {
    const bucket = new Bucket({});

    expect(compileAuthoringConfig({ resources: { firstName: bucket } }).config.resources).toHaveProperty('firstName');
    expect(compileAuthoringConfig({ resources: { secondName: bucket } }).config.resources).toHaveProperty('secondName');
    expect(bucket).not.toHaveProperty('resourceName');
  });

  test('treats every top-level resource class as a resource, including the formerly misclassified classes', () => {
    const provisioner = new CustomResourceDefinition({
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/provisioner.ts' } }
    });
    const provisionedThing = new CustomResourceInstance({ definitionName: provisioner, resourceProperties: {} });
    const edgeHandler = new EdgeLambdaFunction({
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/edge.ts' } }
    });
    const api = new HttpApiGateway({ cdn: { enabled: true, edgeFunctions: { onRequest: edgeHandler } } });
    const { config } = compileAuthoringConfig({ resources: { api, edgeHandler, provisionedThing, provisioner } });

    expect((config.resources.provisionedThing!.properties as Record<string, unknown>).definitionName).toBe(
      'provisioner'
    );
    expect(
      (config.resources.api!.properties as { cdn: { edgeFunctions: Record<string, unknown> } }).cdn.edgeFunctions
        .onRequest
    ).toBe('edgeHandler');

    for (const resourceType of [
      'custom-resource-definition',
      'custom-resource-instance',
      'deployment-script',
      'edge-lambda-function'
    ]) {
      expect(getResourceByType(resourceType)).toBeDefined();
    }
  });

  test('exports every configured resource constructor at runtime', () => {
    const expectedClassNames = RESOURCES_CONVERTIBLE_TO_CLASSES.map(({ className }) => className).toSorted();
    const exportedConstructors: Record<string, unknown> = { ...authoringExports };

    expect(Object.keys(resourceClasses).toSorted()).toEqual(expectedClassNames);
    for (const className of expectedClassNames) {
      expect(exportedConstructors[className]).toBeFunction();
    }
  });

  test('publishes augmented props for every resource with supported connections', () => {
    for (const resource of RESOURCES_CONVERTIBLE_TO_CLASSES) {
      const definition: ResourceDefinition = resource;
      if (definition.canConnectTo?.length) {
        expect(definition.hasAugmentedProps).toBe(true);
      }
    }
  });

  test('keeps connection capabilities aligned across matching compute families', () => {
    const targetsFor = (className: ResourceDefinition['className']): ResourceClassName[] => [
      ...(RESOURCES_CONVERTIBLE_TO_CLASSES.find((resource) => resource.className === className)?.canConnectTo || [])
    ];
    const agentCoreTargets: ResourceClassName[] = [
      'AgentCoreRuntime',
      'AgentCoreMemory',
      'AgentCoreGateway',
      'AgentCoreBrowser',
      'AgentCoreCodeInterpreter'
    ];
    const standardTargets: ResourceClassName[] = [
      'RelationalDatabase',
      'DsqlDatabase',
      'EmailSender',
      'AppSyncApi',
      ...agentCoreTargets,
      'Bucket',
      'HostingBucket',
      'DynamoDbTable',
      'EventBus',
      'Redis',
      'MongoDbAtlasCluster',
      'UpstashRedis',
      'SqsQueue',
      'SnsTopic',
      'KinesisStream',
      'StateMachine',
      'DurableWorkflow',
      'OpenSearchDomain',
      'EfsFilesystem'
    ];
    const vpcComputeTargets: ResourceClassName[] = [
      ...standardTargets.slice(0, 2),
      'KafkaCluster',
      ...standardTargets.slice(2)
    ];
    const vpcServiceTargets: ResourceClassName[] = [...vpcComputeTargets, 'WebSocketApiGateway'];
    const applicationTargets: ResourceClassName[] = [
      ...standardTargets,
      'PrivateService',
      'WebService',
      'LambdaFunction',
      'BatchJob',
      'UserAuthPool'
    ];

    for (const className of ['PrivateService', 'WorkerService', 'BatchJob'] as const) {
      expect(targetsFor(className)).toEqual(vpcServiceTargets);
    }
    expect(targetsFor('WebService')).toEqual([...vpcServiceTargets, 'PrivateService']);
    expect(targetsFor('MultiContainerWorkload')).toEqual([
      ...vpcServiceTargets,
      'LambdaFunction',
      'BatchJob',
      'UserAuthPool'
    ]);
    for (const className of ['LambdaFunction', 'DurableWorkflow'] as const) {
      expect(targetsFor(className)).toEqual([
        ...vpcServiceTargets,
        'PrivateService',
        'WebService',
        'LambdaFunction',
        'BatchJob',
        'UserAuthPool'
      ]);
    }
    for (const className of [
      'AstroWeb',
      'NuxtWeb',
      'SvelteKitWeb',
      'SolidStartWeb',
      'TanStackWeb',
      'RemixWeb',
      'AgentCoreRuntime'
    ] as const) {
      expect(targetsFor(className)).toEqual(applicationTargets);
    }
    expect(targetsFor('NextjsWeb')).toEqual([
      ...standardTargets,
      'WebSocketApiGateway',
      ...applicationTargets.slice(standardTargets.length)
    ]);
    expect(targetsFor('CustomResourceDefinition')).toEqual([...standardTargets, 'PrivateService']);
    expect(targetsFor('EdgeLambdaFunction')).toEqual([...standardTargets, 'PrivateService']);
    expect(targetsFor('DeploymentScript')).toEqual([...vpcComputeTargets, 'PrivateService']);
  });

  test('every option class compiles to the `type` the configuration model gives it', () => {
    for (const [className, OptionClass] of Object.entries(typePropertyClasses)) {
      const option = new (OptionClass as new (properties?: object) => { type: string })({ marker: true });
      const { config } = compileAuthoringConfig({ resources: {}, variables: { option } });

      expect((authoringExports as Record<string, unknown>)[className]).toBe(OptionClass);
      expect(OptionClass.name).toBe(className);
      expect(config.variables?.option).toEqual({
        type: CONFIG_CLASSES[className]?.type ?? 'iot',
        properties: { marker: true }
      });
    }
    // Nothing for an option without properties, so it stays as short as the YAML.
    const { config } = compileAuthoringConfig({ resources: {}, variables: { option: new ValkeyServerlessEngine() } });
    expect(config.variables?.option).toEqual({ type: 'valkey-serverless' });
  });

  test('resolves a script used by a hook to its key in `scripts`', () => {
    const migrate = new LocalScript({ executeCommand: 'npm run migrate' });
    const config = { resources: {}, hooks: { afterDeploy: [{ scriptName: migrate }, { scriptName: 'seed' }] } };

    expect(compileAuthoringConfig({ ...config, scripts: { migrateDatabase: migrate } }).config.hooks).toEqual({
      afterDeploy: [{ scriptName: 'migrateDatabase' }, { scriptName: 'seed' }]
    });
    expect(() => compileAuthoringConfig(config)).toThrow(
      'A Stacktape script is referenced as `scriptName` but is not registered in the returned `scripts` object.'
    );
  });

  test('resolves lists of referenced resources', () => {
    const api = new WebService({
      packaging: new PrebuiltImagePackaging({ image: 'nginx' }),
      resources: { cpu: 1, memory: 1024 }
    });
    const { config } = compileAuthoringConfig({
      resources: { api },
      stackConfig: { sleep: { keepAwake: [api, 'other'] } }
    });
    expect(config.stackConfig).toEqual({ sleep: { keepAwake: ['api', 'other'] } });
  });

  test('resolves resource parameters inside $CfFormat', () => {
    const database = new RelationalDatabase({
      engine: new RdsEnginePostgres({ version: '17', primaryInstance: { instanceSize: 'db.t4g.micro' } }),
      credentials: { masterUserPassword: 'secret' }
    });
    const url = $CfFormat('postgres://{}:{}/{}', database.host, database.port, $Secret('database.name'));
    const { config } = compileAuthoringConfig({
      resources: { mainDatabase: database },
      variables: { url, nested: $CfFormat('{}?ssl=true', url) }
    });

    const expectedUrl =
      "$CfFormat(\"postgres://{}:{}/{}\",$ResourceParam('mainDatabase','host'),$ResourceParam('mainDatabase','port'),$Secret('database.name'))";
    expect(config.variables).toEqual({ url: expectedUrl, nested: `$CfFormat("{}?ssl=true",${expectedUrl})` });
    expect(() => `${url}`).toThrow('cannot be converted to a string while the config is being authored');
    expect(() => compileAuthoringConfig({ resources: {}, variables: { url } })).toThrow(
      'is not registered in the returned `resources` object'
    );
  });

  test('variables written as a list resolve references like variables written as an object', () => {
    const api = new HttpApiGateway({});
    const handler = new LambdaFunction({
      packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/index.ts' } },
      environment: [
        { name: 'API_URL', value: api.url },
        { name: 'RETRIES', value: 2 }
      ]
    });
    const { config } = compileAuthoringConfig({ resources: { api, handler } });
    expect(config.resources.handler).toMatchObject({
      properties: {
        environment: [
          { name: 'API_URL', value: "$ResourceParam('api','url')" },
          { name: 'RETRIES', value: 2 }
        ]
      }
    });
  });
});

describe('defineConfig project settings', () => {
  const params = { stage: 'dev', region: '', cliArgs: {}, command: 'deploy', awsProfile: 'default' };

  test.each([
    ['production', true],
    ['prod-eu', true],
    ['pre-prod', false],
    ['main', false]
  ])('`isProd` follows the name of stage %s, not the returned stage type', (stage, expected) => {
    const seen: boolean[] = [];
    const callback = ({ isProd }: { isProd: boolean }) => {
      seen.push(isProd);
      return { stackConfig: { stageType: isProd ? 'non-production' : 'production' }, resources: {} } as const;
    };
    defineConfig(callback)({ ...params, stage });
    defineConfig({ projectName: 'shop' }, callback)({ ...params, stage });
    expect(seen).toEqual([expected, expected]);
  });

  test('passes declared settings to the callback and keeps them in the serializable config', () => {
    const defined = defineConfig({ projectName: 'shop', region: 'eu-west-1' }, ({ projectName, region }) => ({
      variables: { target: `${projectName}/${region}` },
      resources: { uploads: new Bucket({}) }
    }));

    expect(getConfigSettings(defined)).toEqual({ projectName: 'shop', region: 'eu-west-1' });
    expect(Object.keys(defined)).toEqual([]);
    const { config } = defined(params);
    expect(config).toMatchObject({ projectName: 'shop', region: 'eu-west-1' });
    expect(config.variables).toEqual({ target: 'shop/eu-west-1' });
  });

  test('passes the effective target when a flag overrides a declared setting', () => {
    let received: unknown;
    const defined = defineConfig({ projectName: 'shop', region: 'eu-west-1' }, ({ projectName, region }) => {
      received = { projectName, region };
      return { resources: {} };
    });

    const { config } = defined({ ...params, projectName: 'shop-copy', region: 'us-east-1' });
    expect(received).toEqual({ projectName: 'shop-copy', region: 'us-east-1' });
    expect(config).toMatchObject({ projectName: 'shop', region: 'eu-west-1' });
  });

  test('rejects project settings returned from the callback with the supported form', () => {
    const returningProjectName = defineConfig(() => ({ projectName: 'shop', resources: {} }) as never);
    const returningRegion = defineConfig(
      { projectName: 'shop' },
      () => ({ region: 'eu-west-1', resources: {} }) as never
    );

    expect(() => returningProjectName(params)).toThrow(
      "Declare `projectName` in the first argument of defineConfig instead of returning it from the callback: export default defineConfig({ projectName: 'my-app', region: 'eu-west-1' }"
    );
    expect(() => returningRegion(params)).toThrow('Declare `region` in the first argument of defineConfig');
  });

  test('rejects malformed settings objects', () => {
    expect(() => defineConfig({ projectName: 'shop', stage: 'dev' } as never, () => ({ resources: {} }))).toThrow(
      'defineConfig settings accept only `projectName` and `region`, not `stage`.'
    );
    expect(() => defineConfig({ region: 42 } as never, () => ({ resources: {} }))).toThrow(
      'defineConfig setting `region` must be a non-empty string literal'
    );
    expect(() => defineConfig({ projectName: 'shop' }, undefined as never)).toThrow(
      'The second argument of defineConfig must be the config function'
    );
  });
});
