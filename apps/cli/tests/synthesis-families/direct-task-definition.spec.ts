/**
 * What a code-only deploy registers with ECS itself, for a container service and its release command: a copy of the
 * revision CloudFormation registered, with the new images. `cloudFormationRevisionOf` plays CloudFormation here.
 */
import type { ContainerDefinition, TaskDefinition } from '@aws-sdk/client-ecs';
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CompiledStacktapeConfig } from '@stacktape/config-authoring';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { resolveReleaseCommand } from '@domain-services/config-manager/utils/release-commands';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { templateManager } from '@domain-services/template-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import {
  planReleaseTaskDefinition,
  readDeployedTaskDefinitions,
  registerReleaseTaskDefinition
} from '../../src/commands/_utils/cw-deployment';
import { confirmLosingFiles, warnAboutLostFileSystems } from '../../src/commands/_utils/lost-file-systems';
import * as agentMode from '../../src/commands/_utils/agent-mode';
import { planFastDeploy } from '../../src/commands/deploy/fast-deploy';
import { existingResourcesOf, synthesizeFixture } from '../characterization/synthesis-fixture';

const SECRET_ARN = 'arn:aws:secretsmanager:eu-west-1:123456789999:secret:db-AbCdEf';
const taskDefinition = cfLogicalNames.ecsTaskDefinition('api');
const releaseTaskDefinition = cfLogicalNames.ecsReleaseTaskDefinition('api');
const spies: { mockRestore: () => void }[] = [];
let warnings: string[];

beforeEach(() => {
  warnings = [];
  awsSdkManager.init({ credentials: { accessKeyId: 'test', secretAccessKey: 'test' }, region: 'eu-west-1' });
  spies.push(
    spyOn(tuiManager, 'warn').mockImplementation(((message: string) => void warnings.push(message)) as never),
    spyOn(awsSdkManager.parameterStore, 'get').mockResolvedValue({
      Parameter: { Type: 'SecureString', Version: 3 }
    } as never),
    spyOn(awsSdkManager.secrets, 'get').mockResolvedValue({
      ARN: SECRET_ARN,
      VersionId: 'version-1',
      SecretString: '{"password":"secret"}'
    } as never)
  );
});
afterEach(() => {
  spies.splice(0).forEach((spy) => spy.mockRestore());
  stackManager.existingStackResources = [];
});

/** A value of the template after CloudFormation resolved its functions, with a made-up value for each reference. */
const resolved = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replace(/\{\{resolve:(.+?)\}\}/g, 'dynamic-$1');
  if (Array.isArray(value)) return value.map(resolved);
  if (value === null || typeof value !== 'object') return value;
  if ('Ref' in value) return `ref-${value.Ref}`;
  if ('Fn::GetAtt' in value) return `attribute-${[value['Fn::GetAtt']].flat().join('.')}`;
  if ('Fn::Sub' in value) return `sub-${JSON.stringify(value['Fn::Sub'])}`;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolved(item)]));
};

/** The shape ECS returns. The code only copies it, so apart from the names it reads, any spelling does. */
const inEcsForm = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(inEcsForm);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key === 'EFSVolumeConfiguration' ? 'efsVolumeConfiguration' : `${key[0]!.toLowerCase()}${key.slice(1)}`,
      inEcsForm(item)
    ])
  );
};
const definitionOf = (template: CloudFormationTemplate, logicalName: string) =>
  inEcsForm(resolved(template.Resources[logicalName]!.Properties)) as TaskDefinition & {
    family: string;
    containerDefinitions: ContainerDefinition[];
    tags?: unknown[];
  };

const builtImage = (name: string, version: string) => `${deploymentArtifactManager.repositoryUrl}:${name}-${version}`;
/** Gives the containers of these services the images a deploy built. The `agent` sidecar keeps the image it names. */
const setBuiltImages = (template: CloudFormationTemplate, version: string, names: string[]) => {
  for (const logicalName of names.flatMap((name) => [
    cfLogicalNames.ecsTaskDefinition(name),
    cfLogicalNames.ecsReleaseTaskDefinition(name)
  ])) {
    const { ContainerDefinitions: containers = [] } = (template.Resources[logicalName]?.Properties ?? {}) as {
      ContainerDefinitions?: { Name: string; Image: string }[];
    };
    for (const container of containers) {
      if (container.Name !== 'agent') container.Image = builtImage(container.Name, version);
    }
  }
  return template;
};

type Transforms = Pick<CompiledStacktapeConfig, 'transforms' | 'finalTransform'>;

/** ECS returns the tags beside the definition, with those CloudFormation added. */
const asDescribed = ({ tags = [], ...definition }: TaskDefinition & { tags?: object[] }) => ({
  taskDefinition: definition,
  tags: [...tags, { key: 'aws:cloudformation:stack-name', value: 'shop' }, { key: 'stp:stack-name', value: 'shop' }]
});

/** A stack that CloudFormation deployed with these resources, and whose code has not changed since. */
const deployStack = async (resources: Record<string, unknown>, compiled: Partial<Transforms> = {}) => {
  const deployed = await synthesizeFixture({
    compiledConfig: { config: { resources }, ...compiled } as never,
    workingDir: join(import.meta.dir, 'fixtures')
  });
  deployedStackOverviewManager.stackInfoMap = structuredClone(calculatedStackOverviewManager.stackInfoMap);
  const services = configManager.allContainerWorkloads.map(({ name }) => name);
  setBuiltImages(deployed, 'v1', services);
  templateManager.oldTemplate = deployed;
  templateManager.template = structuredClone(deployed);
  /** What ECS has, by ARN: first the revisions of CloudFormation. */
  const revisions = new Map<string, TaskDefinition>();
  stackManager.existingStackResources = existingResourcesOf(deployed).map((resource) => {
    if (resource.ResourceType !== 'AWS::ECS::TaskDefinition') return resource;
    const arn = `arn:task-definition/${resource.LogicalResourceId}:1`;
    revisions.set(arn, {
      ...definitionOf(deployed, resource.LogicalResourceId!),
      taskDefinitionArn: arn,
      revision: 1,
      status: 'ACTIVE',
      registeredBy: 'cloudformation',
      compatibilities: ['FARGATE']
    });
    return { ...resource, PhysicalResourceId: arn };
  });
  /** Makes the service of a workload run a revision: CloudFormation's, or one with what an earlier CLI registered. */
  const run = (name: string, change: Partial<TaskDefinition> = {}, arn?: string) => {
    const own = revisions.get(`arn:task-definition/${cfLogicalNames.ecsTaskDefinition(name)}:1`)!;
    const running = { ...own, taskDefinitionArn: arn ?? own.taskDefinitionArn, ...change };
    const service = stackManager.existingStackResources.find(
      ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.ecsService(name, false)
    )!;
    Object.assign(service, {
      ecsService: {
        clusterArn: 'cluster',
        serviceName: name,
        taskDefinition: running.taskDefinitionArn,
        enableExecuteCommand: true
      },
      ecsServiceTaskDefinition: asDescribed(running).taskDefinition,
      ecsServiceTaskDefinitionTags: asDescribed(running).tags
    });
  };
  services.forEach((name) => run(name));
  spies.push(
    spyOn(awsSdkManager.ecs, 'getTaskDefinition').mockImplementation((async ({
      ecsTaskDefinitionFamily: arn
    }: {
      ecsTaskDefinitionFamily: string;
    }) => {
      const found = revisions.get(arn);
      if (!found) throw new Error('ClientException: Unable to describe task definition.');
      return asDescribed(found);
    }) as never),
    spyOn(awsSdkManager.ecs, 'listTasks').mockImplementation((async () =>
      services.map((name) => ({ taskArn: `arn:task/cluster/${name}00000001`, group: `service:${name}` }))) as never)
  );
  return {
    revisions,
    run,
    /** New code for these services, as the next deploy's template has it. */
    changeCode: (...names: string[]) => setBuiltImages(templateManager.template, 'v2', names)
  };
};

const plan = async () => {
  const planned = await planFastDeploy({ config: configManager, definitions: await readDeployedTaskDefinitions() });
  return 'plan' in planned ? planned.plan.services : planned.reason;
};

const image = 'public.ecr.aws/docker/library/alpine:3.20';
const packaging = { type: 'prebuilt-image' as const, properties: { image } };
const service = (properties: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) => ({
  type: 'web-service',
  properties: { packaging, resources: { cpu: 0.25, memory: 512 }, ...properties },
  overrides
});
const withFiles = {
  volumeMounts: [{ type: 'efs', properties: { efsFilesystemName: 'files', mountPath: '/data' } }]
};
const addAgent = (properties: Record<string, unknown>) => ({
  ...properties,
  ContainerDefinitions: [...(properties.ContainerDefinitions as object[]), { Name: 'agent', Image: 'agent:1' }]
});

const everyOption = {
  containers: [
    {
      name: 'app',
      packaging: {
        ...packaging,
        properties: { image, command: ['serve'], repositoryCredentialsSecretArn: SECRET_ARN }
      },
      dependsOn: [{ containerName: 'sidecar', condition: 'START' }],
      environment: [
        { name: 'PASSWORD', value: "$Secret('db.password')" },
        { name: 'PLAIN', value: '{{resolve:ssm:/shop/plain:2}}' }
      ],
      secrets: [
        { name: 'TOKEN', valueFrom: "$SsmParam('/shop/token')" },
        { name: 'DB_PASSWORD', valueFrom: "$Secret('db.password')" }
      ],
      internalHealthCheck: { healthCheckCommand: ['CMD-SHELL', 'true'] },
      stopTimeout: 20,
      ...withFiles
    },
    { name: 'sidecar', essential: false, packaging }
  ],
  resources: { cpu: 0.5, memory: 1024, architecture: 'arm64' },
  enableRemoteSessions: true,
  releaseCommand: { container: 'app', command: 'migrate up' },
  tracing: { enabled: true },
  connectTo: ['uploads']
};

test('ECS gets the task definitions CloudFormation makes from the template', async () => {
  const { changeCode } = await deployStack(
    {
      files: { type: 'efs-filesystem' },
      uploads: { type: 'bucket' },
      api: {
        type: 'multi-container-workload',
        properties: everyOption,
        overrides: {
          [taskDefinition]: {
            'ContainerDefinitions.0.DockerLabels': { 'Com.Example.Team': 'Shop' },
            EphemeralStorage: { SizeInGiB: 30 }
          },
          // The release command can have roles and tags of its own.
          [releaseTaskDefinition]: {
            TaskRoleArn: 'arn:aws:iam::123456789999:role/migrate',
            ExecutionRoleArn: { 'Fn::GetAtt': ['MigrateExecutionRole', 'Arn'] },
            Tags: [{ Key: 'Team', Value: 'Database' }]
          }
        }
      }
    },
    { transforms: { [taskDefinition]: addAgent } }
  );
  expect(await plan()).toEqual([]);

  const template = changeCode('api');
  const [update] = (await plan()) as Exclude<Awaited<ReturnType<typeof plan>>, string>;
  const stackTag = { key: 'stp:stack-name', value: 'shop' };
  expect(update!.taskDefinition).toEqual({
    ...definitionOf(template, taskDefinition),
    tags: [stackTag]
  });
  const release = resolveReleaseCommand(update!.workload)!;
  const register = spyOn(awsSdkManager.ecs, 'registerTaskDefinition').mockResolvedValue({
    taskDefinitionArn: 'arn'
  } as never);
  spies.push(register);
  const planned = planReleaseTaskDefinition(release, await readDeployedTaskDefinitions());
  if ('reason' in planned) throw new Error(planned.reason);
  await registerReleaseTaskDefinition(release, new Map([[release.workload.name, planned.taskDefinition]]));
  expect(register.mock.calls[0]![0]).toEqual({
    ...definitionOf(template, releaseTaskDefinition),
    tags: [{ key: 'Team', value: 'Database' }, stackTag]
  });
  expect(update!.taskDefinition.containerDefinitions).toContainEqual(
    expect.objectContaining({ name: 'app', image: builtImage('app', 'v2') })
  );
});

test('an environment value with the same number but other text goes through CloudFormation', async () => {
  await deployStack({ api: service({ environment: [{ name: 'TENANT', value: '1' }] }) });
  const reason = () =>
    deployedStackOverviewManager.findReasonForFullDeployment({
      cfTemplateDiff: templateManager.getOldTemplateDiff(),
      builtImageRepositoryUrl: deploymentArtifactManager.repositoryUrl
    });
  expect(reason()).toBeUndefined();
  templateManager.template = JSON.parse(
    JSON.stringify(templateManager.template).replace('"Name":"TENANT","Value":"1"', '"Name":"TENANT","Value":"001"')
  );
  expect(reason()).toBe(`${taskDefinition} changed`);
});

test('new code starts from the revision of CloudFormation, not from what an earlier CLI left running', async () => {
  const { run, changeCode } = await deployStack(
    { files: { type: 'efs-filesystem' }, api: service(withFiles) },
    { transforms: { [taskDefinition]: addAgent } }
  );
  const damaged = {
    containerDefinitions: [{ name: 'service-container', image: builtImage('service-container', 'v1') }],
    volumes: [{ name: 'efs-files-Root', host: {} }]
  };
  run('api', damaged, 'arn:task-definition/api:2');
  // The lost sidecar and file system are no reason to replace containers whose code has not changed.
  expect(await plan()).toEqual([]);

  const template = changeCode('api');
  expect(await plan()).toMatchObject([
    {
      taskDefinition: {
        containerDefinitions: definitionOf(template, taskDefinition).containerDefinitions,
        volumes: definitionOf(template, taskDefinition).volumes
      }
    }
  ]);
});

test('a container that is missing is no new code, also when it shares the image of the app', async () => {
  const { run } = await deployStack(
    { api: service() },
    {
      transforms: {
        [taskDefinition]: (properties) => {
          const [app] = (properties as { ContainerDefinitions: object[] }).ContainerDefinitions;
          return { ...properties, ContainerDefinitions: [app, { ...app, Name: 'init', Essential: false }] };
        }
      }
    }
  );
  // CloudFormation deployed v1. A later code-only deploy of an earlier CLI released v2 and lost the init container.
  const v2 = builtImage('app', 'v2');
  const release = (tag: string) => {
    const released = structuredClone(templateManager.oldTemplate);
    const { ContainerDefinitions } = released.Resources[taskDefinition]!.Properties as {
      ContainerDefinitions: { Image: string }[];
    };
    for (const container of ContainerDefinitions) container.Image = tag;
    return released;
  };
  run('api', { containerDefinitions: [{ name: 'service-container', image: v2 }] }, 'arn:task-definition/api:2');
  spies.push(
    spyOn(stackManager, 'lastVersion', 'get').mockReturnValue('v000002'),
    spyOn(deploymentArtifactManager, 'getTemplate').mockResolvedValue(release(v2))
  );
  templateManager.template = release(v2);
  expect(await plan()).toEqual([]);
  templateManager.template = release(builtImage('app', 'v3'));
  expect(await plan()).toHaveLength(1);
});

test('a release command that a transform sends elsewhere needs CloudFormation', async () => {
  const releaseCommand = cfLogicalNames.releaseCommandCustomResource('api');
  const plannedWith = async (transforms: Transforms['transforms']) => {
    await deployStack({ api: service({ releaseCommand: 'migrate up' }) }, { transforms });
    const release = resolveReleaseCommand(configManager.allContainerWorkloads[0]!)!;
    return planReleaseTaskDefinition(release, await readDeployedTaskDefinitions());
  };
  expect(await plannedWith({})).toHaveProperty('taskDefinition');
  const reason = 'an override or a transform changes how the release command of api runs';
  expect(
    await plannedWith({
      [releaseCommand]: (properties) => ({
        ...properties,
        releaseCommand: { ...(properties.releaseCommand as object), taskDefinition: 'api-release:2' }
      })
    })
  ).toEqual({ reason });
  expect(
    await plannedWith({
      [cfLogicalNames.ecsService('api', false)]: (properties) => ({
        ...properties,
        NetworkConfiguration: { AwsvpcConfiguration: { Subnets: ['subnet-other'] } }
      })
    })
  ).toEqual({ reason });
});

describe('a running service without its file system', () => {
  const lost = { volumes: [{ name: 'efs-files-Root', host: {} }] };
  const warn = async () => warnAboutLostFileSystems(await readDeployedTaskDefinitions());
  const deployFiles = () => deployStack({ files: { type: 'efs-filesystem' }, api: service(withFiles) });

  test('is reported, also when AWS no longer has the revision or the operation removes the service', async () => {
    const { run, revisions } = await deployFiles();
    expect(await warn()).toEqual([]);
    run('api', lost, 'arn:task-definition/api:2');
    expect(await warn()).toMatchObject([{ name: 'api', paths: ['/data'] }]);
    expect(warnings[0]).toContain('lost when those are replaced');
    revisions.clear();
    expect(await warn()).toMatchObject([{ name: 'api', paths: ['/data'] }]);

    // The next configuration has the service under another name.
    await synthesizeFixture({
      compiledConfig: { config: { resources: { renamed: service() } } } as never,
      workingDir: join(import.meta.dir, 'fixtures'),
      deployedTemplate: templateManager.oldTemplate,
      existingStackResources: stackManager.existingStackResources
    });
    expect(configManager.allContainerWorkloads.map(({ name }) => name)).toEqual(['renamed']);
    expect(await warn()).toMatchObject([{ name: 'api', paths: ['/data'] }]);
  });

  test('is a question in a terminal, and none with --yes', async () => {
    const ask = spyOn(tuiManager, 'promptConfirm').mockResolvedValue(false);
    spies.push(ask, spyOn(agentMode, 'canAskForConfirmation').mockReturnValue(true));
    const services = [{ ecsServiceArn: 'arn', name: 'api', paths: ['/data'] }];
    expect(await confirmLosingFiles([])).toBe(true);
    expect(await confirmLosingFiles(services)).toBe(false);
    spies.push(spyOn(globalStateManager, 'args', 'get').mockReturnValue({ autoConfirmOperation: true } as never));
    expect(await confirmLosingFiles(services)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  test('stops the command when AWS cannot be asked', async () => {
    const { run } = await deployFiles();
    run('api', lost, 'arn:task-definition/api:2');
    spies.push(spyOn(awsSdkManager.ecs, 'getTaskDefinition').mockRejectedValue(new Error('ThrottlingException')));
    await expect(warn()).rejects.toThrow('ThrottlingException');
  });

  test('is not certain when the service could not be read, unless it has no file system', async () => {
    const { run } = await deployStack({
      files: { type: 'efs-filesystem' },
      api: service(withFiles),
      plain: service()
    });
    run('api', lost, 'arn:task-definition/api:2');
    for (const resource of stackManager.existingStackResources) {
      delete resource.ecsService;
      delete resource.ecsServiceTaskDefinition;
    }
    expect(await warn()).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining('could not check whether the containers of api')]);
  });

  test('is not one whose volume only has another name', async () => {
    const { run, revisions } = await deployFiles();
    const own = revisions.get(`arn:task-definition/${taskDefinition}:1`)!;
    run('api', JSON.parse(JSON.stringify(own).replaceAll('efs-files-Root', 'renamed')), 'arn:task-definition/api:2');
    expect(await warn()).toEqual([]);
  });

  test('is not certain when the revision is gone and the template computes its volumes', async () => {
    const { run, revisions } = await deployFiles();
    run('api', lost, 'arn:task-definition/api:2');
    revisions.clear();
    const { Properties } = templateManager.oldTemplate.Resources[taskDefinition]!;
    const { Volumes, ContainerDefinitions } = Properties as {
      Volumes: unknown;
      ContainerDefinitions: { MountPoints: unknown }[];
    };
    const [container] = ContainerDefinitions;
    const computed = (list: unknown) => ({ 'Fn::If': ['Always', list, []] });
    for (const change of [
      { ContainerDefinitions: [{ ...container, MountPoints: computed(container!.MountPoints) }] },
      { ContainerDefinitions, Volumes: computed(Volumes) }
    ]) {
      Object.assign(Properties!, change);
      expect(await warn()).toEqual([]);
    }
    expect(warnings).toEqual(Array(2).fill(expect.stringContaining('could not check')));
  });

  describe.skipIf(process.platform === 'win32')('gets commands, run here as they are printed, that', () => {
    let directory: string;
    let paths: string[];
    let commands: string[];
    const execute = (command: string) => {
      const { stdout, exitCode } = Bun.spawnSync(['sh', '-c', command], {
        cwd: directory,
        env: { ...process.env, PATH: `${directory}:${process.env.PATH}` }
      });
      return { stdout: stdout.toString(), exitCode };
    };
    const archives = () => readdirSync(directory).filter((name) => name.endsWith('.tar.gz'));
    beforeEach(async () => {
      directory = mkdtempSync(join(tmpdir(), 'lost-files-'));
      // The names of the first two differ only in a character that a file name cannot have.
      paths = ['data/archive', 'data-archive', "it's $HOME"].map((path) => join(directory, path));
      for (const [index, path] of paths.entries()) {
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, `file-${index}.txt`), 'written since');
      }
      const { run } = await deployStack({
        files: { type: 'efs-filesystem' },
        api: service({
          volumeMounts: paths.map((mountPath, index) => ({
            type: 'efs',
            properties: { efsFilesystemName: 'files', rootDirectory: `/${index}`, mountPath }
          }))
        })
      });
      run('api', { volumes: [] }, 'arn:task-definition/api:2');
      await warn();
      // Stands for `container exec`: runs the command here and prints it and its output as that command does.
      const stacktape = join(directory, 'stacktape');
      writeFileSync(
        stacktape,
        `#!/usr/bin/env bun
const command = process.argv[process.argv.indexOf('--command') + 1];
const { stdout, stderr } = Bun.spawnSync(['sh', '-c', command]);
const output = '\\nStarting session\\n' + stderr + stdout + '\\r\\n\\nExiting session';
console.log(JSON.stringify({ command, output, exitCode: 0 }, null, 2));
`
      );
      chmodSync(stacktape, 0o755);
      commands = warnings[0]!.split('\n').filter((line) => line.startsWith('stacktape '));
    });
    afterEach(() => rmSync(directory, { recursive: true }));

    test('save every folder to its own archive and keep it when they run again', () => {
      expect(commands).toHaveLength(3);
      expect(commands[0]).toMatch(
        / --stage \S+ --region \S+ --resource-name api --container service-container --task-arn /
      );
      expect(commands.map(execute)).toEqual(
        paths.map((_, index) => ({ exitCode: 0, stdout: expect.stringContaining(`./file-${index}.txt`) }))
      );
      expect(archives()).toHaveLength(3);
      const saved = () => archives().map((name) => readFileSync(join(directory, name), 'base64'));
      const before = saved();
      writeFileSync(join(paths[0]!, 'later.txt'), '');
      expect(execute(commands[0]!)).toMatchObject({ exitCode: 1, stdout: expect.stringContaining('FAILED') });
      expect(saved()).toEqual(before);
    });

    test('fail when the folder cannot be read, or not all of it', () => {
      rmSync(paths[0]!, { recursive: true });
      expect(execute(commands[0]!)).toMatchObject({ exitCode: 1, stdout: expect.stringContaining('FAILED') });
      chmodSync(join(paths[1]!, 'file-1.txt'), 0);
      expect(execute(commands[1]!)).toMatchObject({ exitCode: 1, stdout: expect.stringContaining('FAILED') });
    });
  });
});

test('a service that a transform gave another task definition is left alone, and its new code needs CloudFormation', async () => {
  const { run, changeCode } = await deployStack(
    { api: service() },
    {
      transforms: {
        [cfLogicalNames.ecsService('api', false)]: (properties) => ({ ...properties, TaskDefinition: 'pinned:2' })
      }
    }
  );
  run('api', { containerDefinitions: [{ name: 'service-container', image: 'pinned' }] }, 'pinned:2');
  expect(await plan()).toEqual([]);
  changeCode('api');
  expect(await plan()).toBe('api runs a task definition that an override or a transform chose');
});

test('values only CloudFormation can resolve keep the fast path, for the service and the ones beside it', async () => {
  const { changeCode } = await deployStack({
    api: service(
      { environment: [{ name: 'LIMIT', value: '{{resolve:ssm:/shop/limit:2}}' }] },
      {
        [taskDefinition]: {
          'ContainerDefinitions.0.Environment.0': {
            Name: 'CLUSTER',
            Value: { 'Fn::GetAtt': [cfLogicalNames.ecsCluster('api'), 'Arn'] }
          }
        }
      }
    ),
    worker: { ...service(), type: 'worker-service' }
  });
  expect(await plan()).toEqual([]);
  changeCode('worker');
  expect(await plan()).toMatchObject([{ workload: { name: 'worker' } }]);
  changeCode('api', 'worker');
  expect(JSON.stringify(await plan())).toContain(
    `{"name":"CLUSTER","value":"attribute-${cfLogicalNames.ecsCluster('api')}.Arn"}`
  );
});

test('an unchanged Convex backend and dashboard are not planned', async () => {
  await deployStack({ backend: { type: 'convex', properties: { appDirectory: '.' } } });
  expect(configManager.allContainerWorkloads.length).toBeGreaterThan(1);
  expect(await plan()).toEqual([]);
});

test.each<[string, Partial<TaskDefinition> | undefined, string]>([
  ['no longer exists', undefined, 'no longer exists'],
  ['is not active', { status: 'INACTIVE' }, 'is not active'],
  ['lacks a container', { containerDefinitions: [] }, 'has no container service-container']
])('new code goes through CloudFormation when its revision %s', async (_, change, reason) => {
  const { revisions, run, changeCode } = await deployStack({ api: service() });
  run('api', {}, 'arn:task-definition/api:2');
  const arn = `arn:task-definition/${taskDefinition}:1`;
  if (change) revisions.set(arn, { ...revisions.get(arn), ...change });
  else revisions.delete(arn);
  expect(await plan()).toEqual([]);
  changeCode('api');
  expect(await plan()).toBe(`the deployed ${taskDefinition} ${reason}`);
});
