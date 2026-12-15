import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { NPM_RELEASE_FOLDER_PATH } from 'src/config/project-paths';
import { logInfo, logSuccess } from '@scripts/support/logging';
import * as ts from 'typescript';

/**
 * Compiles a real consumer against a built `stacktape` package, the way a customer's project does.
 *
 * The npm build emits `index.d.ts`, `types.d.ts`, `cloudformation.d.ts` and `plain.d.ts`. Nothing checked that
 * the names those files export actually resolve, so aliases pointing at types that were never generated —
 * `plain.BudgetControl`, the Convex override and transform types — shipped broken. This is a no-emit program
 * with `skipLibCheck` off, so a dangling published name is an error rather than a silent `any`.
 *
 * The package directory is always explicit. Verifying "whatever is in `__release-npm`" would happily pass
 * against a stale directory from an unrelated build, which is exactly what this is supposed to prevent.
 */
const REQUIRED_DECLARATIONS = ['index.d.ts', 'types.d.ts', 'cloudformation.d.ts', 'plain.d.ts'];

/** Exported names a customer is entitled to import; every one of these has shipped in a published release. */
const consumerFixtureFor = (packageDir: string) => {
  const entry = (name: string) => join(packageDir, name).split('\\').join('/');
  return `
import { Alarm, ApplicationLoadBalancerUnhealthyTargetsTrigger, DurableWorkflowFailedRunsTrigger, HostingBucket, MultiContainerWorkload, SyntheticBrowserTest, SyntheticTest, HttpApiGateway, HttpApiIntegration, IamAuthorizer, Redis, SlackAppIntegration, ValkeyServerlessEngine, WebSocketLambdaAuthorizer, LambdaErrorRateTrigger, LambdaFunction, LambdaS3FilesMount, LocalScript, StateMachine, WebService, WebServiceAlbLoadBalancing, Bucket, Convex, IotIntegration, cfnResource, cfnResourceUnchecked, defineConfig, getAtt, ref, sub, $CfFormat, $Secret } from '${entry('index')}';
// @ts-expect-error the YAML directive has no TypeScript form; callbacks read isProd
import { $IsProd } from '${entry('index')}';
// @ts-expect-error the YAML directive has no TypeScript form; callbacks read isProd
import { $IfProd } from '${entry('index')}';
import type { CloudFormationTemplate, FinalTransform } from '${entry('index')}';
import type { StacktapeConfig, StacktapeBudgetControlPlain, IotIntegrationProps } from '${entry('types')}';
// @ts-expect-error v4 TypeScript configs no longer expose the legacy named getConfig function type
import type { GetConfigFunction } from '${entry('types')}';
import { cfnResource as cfnResourceFromSubpath } from '${entry('cloudformation')}';
import type { AnyCloudFormationResource, Intrinsic } from '${entry('cloudformation')}';

const api = new LambdaFunction({
  packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/index.ts' } }
});
const site = new WebService({
  packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/server.ts' } },
  resources: { cpu: 0.25, memory: 512 }
});
const uploads = new Bucket({ versioning: true });
const gateway = new HttpApiGateway({});
const route = new HttpApiIntegration({ httpApiGatewayName: gateway, method: 'GET', path: '/' });
const namedConnection = new LambdaFunction({
  packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/named.ts' } },
  connectTo: ['uploads']
});
const invalidConnection = new LambdaFunction({
  packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/invalid.ts' } },
  // @ts-expect-error Lambda functions cannot connect to an HTTP API Gateway object
  connectTo: [gateway]
});
const workflow = new StateMachine({
  definition: { StartAt: 'Done', States: { Done: { Type: 'Succeed' } } },
  connectTo: [api]
});
const invalidWorkflow = new StateMachine({
  definition: { StartAt: 'Done', States: { Done: { Type: 'Succeed' } } },
  // @ts-expect-error state machines can connect only to Lambda functions and batch jobs
  connectTo: [uploads]
});
const seed = new LocalScript({ executeCommand: 'bun run seed.ts', connectTo: [uploads] });
const invalidScriptConnection = new LocalScript({
  executeCommand: 'bun run invalid.ts',
  // @ts-expect-error scripts cannot connect to resources with no access contract
  connectTo: [gateway]
});
// @ts-expect-error resource names come from their key in the resources object
new Bucket('legacy-explicit-name', { versioning: true });
// @ts-expect-error resource constructors are source-typed rather than accepting arbitrary bags
new Bucket({ propertyThatDoesNotExist: true });
// @ts-expect-error a bucket object cannot stand in for an HTTP API Gateway resource reference
new HttpApiIntegration({ httpApiGatewayName: uploads, method: 'GET', path: '/wrong-target' });
// Convex has no modelled CloudFormation children, so its constructor takes the ordinary authored props.
const backend = new Convex({ appDirectory: './convex' });

// The IoT integration class and its props type have to agree. The class used to take an untyped bag while the
// published type described { sql, sqlVersion? }, so nothing noticed that the two had drifted apart.
const iotProperties: IotIntegrationProps = { sql: "SELECT * FROM 'devices/+/telemetry'", sqlVersion: '2016-03-23' };
const iotTrigger = new IotIntegration(iotProperties);
const minimalIotTrigger = new IotIntegration({ sql: "SELECT * FROM 'devices/#'" });
const mount = new LambdaS3FilesMount({
  accessPointArn: 'arn:aws:s3files:us-east-1:111111111111:fs/fs-abc/ap-abc',
  mountPath: '/mnt/data'
});
const mountPath: string = mount.properties.mountPath;
const iotSql: string = iotTrigger.properties.sql;
const highErrorRate = new Alarm({
  trigger: new LambdaErrorRateTrigger({ thresholdPercent: 5 }),
  includeInHistory: false,
  description: 'Handler errors'
});
const alarmThreshold: number = highErrorRate.trigger.properties.thresholdPercent;
// @ts-expect-error published helper properties retain their authored type instead of becoming any
void iotTrigger.properties.propertyThatDoesNotExist;
// @ts-expect-error alarm instances preserve the specific trigger properties
void highErrorRate.trigger.properties.propertyThatDoesNotExist;
// @ts-expect-error volume mounts accept their inner properties rather than a nested discriminated union
new LambdaS3FilesMount({ type: 's3files', properties: { accessPointArn: 'arn', mountPath: '/mnt/data' } });
// Classes of options without properties, with optional ones, and with a reference of their own.
const signedRoute = new HttpApiIntegration({ httpApiGatewayName: gateway, method: 'GET', path: '/signed', authorizer: new IamAuthorizer() });
const cache = new Redis({ engine: new ValkeyServerlessEngine(), defaultUserPassword: 'secret' });
const balancedSite = new WebService({
  packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/server.ts' } },
  resources: { cpu: 0.25, memory: 512 },
  loadBalancing: new WebServiceAlbLoadBalancing({ healthcheckPath: '/health' }),
  alarms: [
    new Alarm({
      trigger: new ApplicationLoadBalancerUnhealthyTargetsTrigger({ thresholdPercent: 50, onlyIncludeTargets: [site] }),
      notificationChannels: [new SlackAppIntegration({ channel: '#alerts' })]
    })
  ],
  environment: { CACHE: $CfFormat('redis://{}:{}', cache.host, cache.port) }
});
// Variables are an object or a list wherever the model has them.
const loginTest = new SyntheticTest({ test: new SyntheticBrowserTest({ scriptPath: 'login.ts' }), environment: { BASE_URL: gateway.url } });
const workload = new MultiContainerWorkload({
  resources: { cpu: 1, memory: 1024 },
  containers: [
    { name: 'web', packaging: { type: 'prebuilt-image', properties: { image: 'nginx' } }, environment: { PORT: 80 } },
    { name: 'sidecar', packaging: { type: 'prebuilt-image', properties: { image: 'nginx' } }, environment: [{ name: 'PORT', value: 81 }] }
  ]
});
const pages = new HostingBucket({ uploadDirectoryPath: 'dist', injectEnvironment: { API_URL: gateway.url } });
const listedVariables = new LambdaFunction({
  packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/listed.ts' } },
  environment: [{ name: 'API_URL', value: gateway.url }]
});
const socketAuthorizer = new WebSocketLambdaAuthorizer({ functionName: api });
const failedRuns = new Alarm({ trigger: new DurableWorkflowFailedRunsTrigger() });
// @ts-expect-error references in option classes accept only the resources that fit
new WebSocketLambdaAuthorizer({ functionName: uploads });
// @ts-expect-error an option without properties takes no argument
new IamAuthorizer({});
const template: CloudFormationTemplate = { Resources: {} };
const finalTransform: FinalTransform = (value) => value;
const bucketReference: Intrinsic = ref('UploadsBucket');
const bucketArn = getAtt('UploadsBucket', 'Arn');
const rawBucket = cfnResource('AWS::S3::Bucket', { BucketName: sub('uploads-\${AWS::AccountId}') });
const rawBucketFromSubpath = cfnResourceFromSubpath('AWS::S3::Bucket', { BucketName: 'uploads' });
// This is a standard AWS resource Stacktape does not synthesize as a child resource. The checked helper must still
// cover the complete generated registry rather than only the types used by Stacktape's override system.
const waitConditionHandle = cfnResource('AWS::CloudFormation::WaitConditionHandle', {});
const thirdPartyResource = cfnResourceUnchecked('Example::Service::Resource', { TargetArn: bucketArn });

export const config = defineConfig({ projectName: 'consumer-fixture', region: 'eu-west-1' }, ({ projectName, isProd }) => ({
  resources: {
    api, site, uploads, backend, gateway, namedConnection, workflow, cache, balancedSite, loginTest, workload, pages, listedVariables,
    plain: { type: 'function', properties: { packaging: { type: 'js-bundle', properties: { entryfilePath: 'src/plain.ts' } }, environment: { STAGE: 'dev' } } }
  },
  scripts: { seed },
  hooks: { afterDeploy: [{ scriptName: seed }, { scriptName: 'seed' }] },
  stackConfig: { sleep: { keepAwake: [site, 'api'] } },
  // A declared project name reaches the callback as a string.
  variables: { project: projectName satisfies string, isProd: isProd satisfies boolean, alarmThreshold, secret: $Secret('db-password'), iot: iotTrigger.type, iotSql, minimalIot: minimalIotTrigger.type, mountPath, route: route.type },
  finalTransform
}));
export const compiledConfig = config({
  stage: 'test',
  region: 'eu-west-1',
  cliArgs: {},
  command: 'synth',
  awsProfile: ''
});
export const compiledResources = compiledConfig.config.resources;
void [signedRoute, socketAuthorizer, failedRuns];
void invalidConnection;
void invalidWorkflow;
void invalidScriptConnection;

export type EveryPublishedNameResolves = [
  StacktapeConfig,
  StacktapeBudgetControlPlain,
  IotIntegrationProps,
  AnyCloudFormationResource,
  typeof bucketReference,
  typeof rawBucket,
  typeof rawBucketFromSubpath,
  typeof waitConditionHandle,
  typeof thirdPartyResource,
  typeof template
];
`;
};

/** Whether `child` is `parent` or lives underneath it, compared as normalized absolute paths. */
const isInside = (parent: string, child: string) => {
  const relativePath = relative(resolve(parent), resolve(child));
  return relativePath === '' || (!relativePath.startsWith('..') && !isAbsolute(relativePath));
};

/**
 * Whether a diagnostic is one this gate is responsible for.
 *
 * Containment, not a substring match on `node_modules`. `verify-release-artifact` verifies the package after
 * `npm install`, so the directory under test is itself `<fixture>/node_modules/stacktape`: a `node_modules`
 * substring filter silently discarded every diagnostic in the published declarations, which is exactly what
 * this gate exists to report.
 */
export const isVerifiedDiagnostic = (diagnostic: ts.Diagnostic, packageDir: string): boolean => {
  // A diagnostic with no file is a program-level failure; it is never someone else's problem.
  if (!diagnostic.file) return true;
  // The declarations under test, wherever they happen to be installed.
  if (isInside(packageDir, diagnostic.file.fileName)) return true;
  // Unrelated third-party packages the consumer fixture happened to pull in.
  if (diagnostic.file.fileName.includes('node_modules')) return false;
  // The consumer fixture itself, and anything else in the repository.
  return true;
};

export const verifyNpmDeclarations = ({ packageDir }: { packageDir: string }) => {
  if (!isAbsolute(packageDir)) {
    throw new Error(`verifyNpmDeclarations needs an absolute package directory, got "${packageDir}".`);
  }

  const missing = REQUIRED_DECLARATIONS.filter((file) => !existsSync(join(packageDir, file)));
  if (missing.length > 0) {
    throw new Error(
      `Cannot verify published declarations: ${missing.join(', ')} missing from ${packageDir}. ` +
        'Build the package first (`bun run build:npm:main`; Linux or macOS, the Bun bundler aborts on Windows).'
    );
  }

  const workspace = mkdtempSync(join(tmpdir(), 'stacktape-npm-consumer-'));
  try {
    const fixturePath = join(workspace, 'consumer.ts');
    writeFileSync(fixturePath, consumerFixtureFor(packageDir), 'utf-8');

    const program = ts.createProgram([fixturePath], {
      noEmit: true,
      strict: true,
      skipLibCheck: false,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.Preserve,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: []
    });

    const errors = ts
      .getPreEmitDiagnostics(program)
      .filter((diagnostic) => isVerifiedDiagnostic(diagnostic, packageDir))
      .map(
        (diagnostic) =>
          `${diagnostic.file?.fileName ?? '<program>'}: TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`
      );

    if (errors.length > 0) {
      throw new Error(
        `The published declarations in ${packageDir} do not typecheck for a consumer:\n${errors.slice(0, 25).join('\n')}`
      );
    }
    logSuccess(`A strict consumer compiles against ${packageDir}.`);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  const [explicitDir] = process.argv.slice(2);
  const packageDir = explicitDir
    ? isAbsolute(explicitDir)
      ? explicitDir
      : join(process.cwd(), explicitDir)
    : NPM_RELEASE_FOLDER_PATH;
  logInfo(`Verifying the published stacktape declarations in ${packageDir}...`);
  verifyNpmDeclarations({ packageDir });
}
