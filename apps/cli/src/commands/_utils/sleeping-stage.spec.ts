import { beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import { buildStageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import { STAGE_STATE_S3_KEY, stageSettingsS3Key } from '@helper-lambdas/stage-runtime/contracts';
import type { PowerBefore, PowerPhase, StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import { stackMetadataNames } from '@stacktape/naming/stack-metadata-names';
// The real modules, loaded before the mocks below replace them, so a mock keeps every export it does not replace.
import * as realTui from '@application-services/tui-manager';
import * as realGlobalState from '@application-services/global-state-manager';
import * as realStackManager from '@domain-services/cloudformation-stack-manager';
import * as realConfigManager from '@domain-services/config-manager';
import * as realOverview from '@domain-services/deployed-stack-overview-manager';
import * as realSdk from '@utils/aws-sdk-manager';
import * as realSsm from '@utils/ssm-session';
import * as realSensitive from '@utils/stack-info-map-sensitive-values';
import * as realAgentMode from './agent-mode';
import * as realEcsService from './deployed-ecs-service';
import * as realFnDeployment from './fn-deployment';
import * as realInitialization from './initialization';
import * as realStage from '../stage';
import * as realScriptUtils from '../script-run/utils';

/**
 * Commands that need a database, a bastion or a service check first whether the stage's sleep stopped it. Each command
 * runs here for real up to its first AWS call; reaching that call (`reached`) means the check let it through.
 */

class ReachedAws extends Error {}

const world = {
  args: {} as Record<string, unknown>,
  canAsk: false,
  answer: true,
  usesSleep: true,
  phase: 'asleep' as PowerPhase,
  before: {} as Partial<PowerBefore>,
  lastWakeSeconds: undefined as number | undefined,
  /** Replaces the state record's read: a failure, or a read that never answers. */
  stateRead: undefined as undefined | 'fails' | 'hangs',
  scripts: {} as Record<string, unknown>,
  deploymentScripts: [] as { name: string; connectTo?: string[] }[],
  reached: [] as string[],
  s3Reads: [] as string[],
  prompts: [] as string[],
  warnings: [] as string[],
  wakes: 0,
  refetches: 0,
  /** The answers of the SSM status of the woken bastion, one per question. */
  agentOnline: [] as boolean[],
  agentDenied: false,
  agentPolls: 0
};

const reach = (what: string) => {
  world.reached.push(what);
  throw new ReachedAws(what);
};

const power: StagePowerSettings = {
  targets: [
    { kind: 'service', resourceName: 'api', logicalId: 'ApiService', needs: ['db'] },
    { kind: 'instance', resourceName: 'db', logicalId: 'DbInstance' },
    { kind: 'group', use: 'bastion', resourceName: 'bastion', logicalId: 'BastionAsg' }
  ],
  // `reportsDb` is in `sleep.keepAwake`: no target, never stopped.
  stillBilling: [{ resourceName: 'reportsDb', reason: 'listed in sleep.keepAwake', monthlyUsd: 13 }]
};
const settings = buildStageSettingsRecord({
  formatVersion: 1,
  stack: { name: 'shop-staging', projectName: 'shop', stage: 'staging', region: 'eu-west-1' },
  stageType: { type: 'non-production', source: 'explicit', positivelyNonProduction: true },
  alertChannels: [],
  features: { 'stage-power': power }
});

/** What a sleep of this stage stopped and has not brought back yet. */
const sleptAll: Partial<PowerBefore> = {
  services: [{ resourceName: 'api', cluster: 'shop', service: 'arn:api', desiredCount: 1 }],
  instances: [{ resourceName: 'db', instanceId: 'shop-staging-db' }],
  groups: [
    { resourceName: 'bastion', groupName: 'shop-staging-bastion', use: 'bastion', minSize: 1, desiredCapacity: 1 }
  ]
};

const stateBody = () =>
  JSON.stringify({
    formatVersion: 1,
    generation: 1,
    features: {
      'stage-power': {
        phase: world.phase,
        before: { services: [], clusters: [], instances: [], groups: [], routes: [], rules: [], ...world.before },
        data: world.lastWakeSeconds ? { lastWakeSeconds: world.lastWakeSeconds } : {}
      }
    }
  });

const stackInfoMap = () => ({
  metadata: { [stackMetadataNames.stageSettingsRevision()]: { value: settings.revision } },
  resources: {
    ...(world.usesSleep && {
      stp_stagePower: {
        resourceType: 'durable-workflow',
        outputs: { stacktapeFeature: 'stage-power', functionName: 'shop-staging-stp_stagePower', aliasArn: 'arn:alias' }
      }
    }),
    api: { resourceType: 'multi-container-workload' },
    db: database(),
    reportsDb: database(),
    cache: {
      resourceType: 'redis',
      referencableParams: { host: { value: 'cache.internal' }, connectionString: { ssmParameterName: '/cache' } }
    },
    bastion: { resourceType: 'bastion' },
    migrate: { resourceType: 'deployment-script' }
  }
});
const database = () => ({
  resourceType: 'relational-database',
  referencableParams: { connectionString: { ssmParameterName: '/db' } }
});

mock.module('@application-services/tui-manager', () => ({
  ...realTui,
  tuiManager: {
    info: () => {},
    debug: () => {},
    warn: (message: string) => world.warnings.push(message),
    promptConfirm: async ({ message }: { message: string }) => {
      world.prompts.push(message);
      return world.answer;
    }
  }
}));
mock.module('@application-services/global-state-manager', () => ({
  ...realGlobalState,
  globalStateManager: {
    get args() {
      return world.args;
    },
    targetStack: { stage: 'staging', stackName: 'shop-staging', globallyUniqueStackHash: 'a0e0b1e' },
    region: 'eu-west-1'
  }
}));
mock.module('@domain-services/deployed-stack-overview-manager', () => ({
  ...realOverview,
  deployedStackOverviewManager: {
    get stackInfoMap() {
      return stackInfoMap();
    },
    getStpResource: ({ nameChain }: { nameChain: string | string[] }) =>
      (stackInfoMap().resources as Record<string, unknown>)[[nameChain].flat()[0]!],
    // After a wake the reloaded stack has the bastion's new instance.
    resolveBastionInstanceInfo: (name?: string) =>
      world.wakes ? { bastionInstanceId: 'i-woken', bastionResourceStpName: name } : reach('bastion instance'),
    resolveBastionTunnelsForTarget: () => reach('bastion tunnel'),
    refreshStackInfoMap: async () => {}
  }
}));
mock.module('@domain-services/cloudformation-stack-manager', () => ({
  ...realStackManager,
  stackManager: {
    refetchStackDetails: async () => {
      world.refetches++;
    },
    existingStackDetails: {},
    existingStackResources: []
  }
}));
mock.module('@domain-services/config-manager', () => ({
  ...realConfigManager,
  configManager: {
    get scripts() {
      return world.scripts;
    },
    get deploymentScripts() {
      return world.deploymentScripts.map((script) => ({
        ...script,
        _nestedResources: { scriptFunction: { name: `${script.name}-function` } }
      }));
    },
    findResourceInConfig: () => ({ resource: { type: 'deployment-script' } })
  }
}));
mock.module('@utils/aws-sdk-manager', () => ({
  ...realSdk,
  awsSdkManager: {
    systemsManager: {
      isInstanceOnline: async ({ instanceId }: { instanceId: string }) => {
        expect(instanceId).toBe('i-woken');
        world.agentPolls++;
        if (world.agentDenied) throw new Error('AccessDeniedException');
        return world.agentOnline.shift() ?? false;
      }
    },
    s3: {
      getObjectIfExists: async ({ bucketName, s3Key }: { bucketName: string; s3Key: string }) => {
        world.s3Reads.push(`${bucketName}/${s3Key}`);
        if (s3Key === stageSettingsS3Key(settings.revision)) return { body: JSON.stringify(settings), etag: '"1"' };
        if (s3Key !== STAGE_STATE_S3_KEY) return undefined;
        if (world.stateRead === 'fails') throw new Error('AccessDenied');
        if (world.stateRead === 'hangs') return new Promise(() => {});
        return { body: stateBody(), etag: '"1"' };
      }
    }
  }
}));
mock.module('@utils/ssm-session', () => ({
  ...realSsm,
  startPortForwardingSessions: async () => reach('port forwarding'),
  runBastionSsmShellSession: async () => reach('bastion session')
}));
mock.module('@utils/stack-info-map-sensitive-values', () => ({
  ...realSensitive,
  locallyResolveSensitiveValue: async ({ ssmParameterName }: { ssmParameterName: string }) =>
    reach(`ssm ${ssmParameterName}`)
}));
mock.module('./initialization', () => {
  const initialized = async () => ({
    args: world.args,
    stackContext: { stage: 'staging', stackName: 'shop-staging', region: 'eu-west-1' }
  });
  return {
    ...realInitialization,
    initializeStackServicesForWorkingWithDeployedStack: initialized,
    initializeStackServicesForLocalResolve: initialized,
    initializeStackServicesForHotSwapDeploy: initialized
  };
});
mock.module('./agent-mode', () => ({
  ...realAgentMode,
  canAskForConfirmation: () => world.canAsk,
  isAgentMode: () => !world.canAsk
}));
mock.module('./deployed-ecs-service', () => ({
  ...realEcsService,
  resolveDeployedEcsService: () => reach('ecs service')
}));
mock.module('./fn-deployment', () => ({
  ...realFnDeployment,
  buildAndUpdateFunctionCode: async () => reach('deployment script function')
}));
mock.module('../script-run/utils', () => ({
  ...realScriptUtils,
  getExecutableScriptFunction: () => () => reach('script')
}));
// The wake itself is `stage wake`'s, tested with the stage commands.
mock.module('../stage', () => ({
  ...realStage,
  wakeStageForCommand: async () => {
    world.wakes++;
    world.phase = 'awake';
    world.before = {};
    return { state: undefined, alreadyThere: false, tookSeconds: 290 };
  }
}));

let guard: typeof import('./sleeping-stage');
let commands: {
  bastionSession: () => Promise<unknown>;
  bastionTunnel: () => Promise<unknown>;
  querySql: () => Promise<unknown>;
  queryRedis: () => Promise<unknown>;
  containerExec: () => Promise<unknown>;
  containerSession: () => Promise<unknown>;
  scriptRun: () => Promise<unknown>;
  deploymentScriptRun: () => Promise<unknown>;
};
beforeAll(async () => {
  guard = await import('./sleeping-stage');
  commands = {
    bastionSession: (await import('../bastion-session')).commandBastionSession,
    bastionTunnel: (await import('../bastion-tunnel')).commandBastionTunnel,
    querySql: (await import('../query-sql')).commandQuerySql,
    queryRedis: (await import('../query-redis')).commandQueryRedis,
    containerExec: (await import('../container-exec')).commandContainerExec,
    containerSession: (await import('../container-session')).commandContainerSession,
    scriptRun: (await import('../script-run')).commandScriptRun,
    deploymentScriptRun: (await import('../deployment-script-run')).commandDeploymentScriptRun
  };
});

beforeEach(() => {
  Object.assign(world, {
    args: {},
    canAsk: false,
    answer: true,
    usesSleep: true,
    phase: 'asleep',
    before: sleptAll,
    lastWakeSeconds: undefined,
    stateRead: undefined,
    scripts: {},
    deploymentScripts: [],
    reached: [],
    s3Reads: [],
    prompts: [],
    warnings: [],
    wakes: 0,
    refetches: 0,
    agentOnline: [],
    agentDenied: false,
    agentPolls: 0
  });
  guard.sleepCheckLimits.readMs = 3000;
  Object.assign(guard.bastionAgentWait, { limitMs: 60, pollMs: 5 });
});

const WAKE = 'stacktape stage wake --stage staging --region eu-west-1';

/** The command stopped before it touched AWS, with this message and hint. */
const stopsWith = async (run: () => Promise<unknown>, message: string, hint?: string) => {
  const error = await run().then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  expect(error).toMatchObject({ code: 'STAGE_ASLEEP', message });
  if (hint) expect(error).toMatchObject({ hints: [hint] });
  expect(world.reached).toEqual([]);
};
/** The check let the command through to its first AWS call. */
const reaches = async (run: () => Promise<unknown>, what: string) => {
  await expect(run()).rejects.toBeInstanceOf(ReachedAws);
  expect(world.reached).toEqual([what]);
};

describe('bastion commands', () => {
  test('bastion session on a sleeping stage says the bastion is stopped and how to wake it', async () => {
    await stopsWith(
      commands.bastionSession,
      'Stage `staging` is asleep, so its bastion `bastion` is stopped.',
      `Wake it with \`${WAKE}\` (about 5 min), then run this command again.`
    );
  });

  test('a tunnel to a database in keepAwake still needs the bastion, which sleeps', async () => {
    world.args = { resourceName: 'reportsDb' };
    await stopsWith(commands.bastionTunnel, 'Stage `staging` is asleep, so its bastion `bastion` is stopped.');
  });

  test('a tunnel to a stopped database names both, and the wake takes as long as the last one', async () => {
    world.args = { resourceName: 'db', bastionResource: 'bastion', projectName: 'shop', profile: 'dev' };
    world.lastWakeSeconds = 130;
    await stopsWith(
      commands.bastionTunnel,
      'Stage `staging` is asleep, so its database `db` and its bastion `bastion` are stopped.',
      `Wake it with \`${WAKE} --projectName shop --profile dev\` (about 2 min), then run this command again.`
    );
  });

  test('an awake stage goes on', async () => {
    world.phase = 'awake';
    world.before = {};
    world.args = { resourceName: 'db' };
    await reaches(commands.bastionTunnel, 'bastion tunnel');
  });

  test('a stage without sleep is not read at all', async () => {
    world.usesSleep = false;
    await reaches(commands.bastionSession, 'bastion instance');
    expect(world.s3Reads).toEqual([]);
  });
});

describe('query commands', () => {
  test('query sql on a stopped database stops before it reads the connection string', async () => {
    world.args = { resourceName: 'db', sql: 'select 1' };
    await stopsWith(commands.querySql, 'Stage `staging` is asleep, so its database `db` is stopped.');
  });

  test('query sql on a database in keepAwake, without a bastion, goes on', async () => {
    world.args = { resourceName: 'reportsDb', sql: 'select 1' };
    await reaches(commands.querySql, 'ssm /db');
  });

  test('query redis goes on: Redis does not sleep', async () => {
    world.args = { resourceName: 'cache' };
    await reaches(commands.queryRedis, 'ssm /cache');
    expect(world.s3Reads).toEqual([]);
  });

  test('query redis through the bastion stops: the bastion sleeps', async () => {
    world.args = { resourceName: 'cache', bastionResource: 'bastion' };
    await stopsWith(commands.queryRedis, 'Stage `staging` is asleep, so its bastion `bastion` is stopped.');
  });
});

describe('container commands', () => {
  test('container exec on a stopped service', async () => {
    world.args = { resourceName: 'api', command: 'ls' };
    await stopsWith(commands.containerExec, 'Stage `staging` is asleep, so its service `api` is stopped.');
  });

  test('container session while the stage goes to sleep: a service not stopped yet counts as stopping', async () => {
    world.phase = 'going-to-sleep';
    world.before = {};
    world.args = { resourceName: 'api' };
    await stopsWith(
      commands.containerSession,
      'Stage `staging` is going to sleep, so its service `api` is stopping.',
      `Wake it with \`${WAKE}\` (about 5 min), then run this command again.`
    );
  });

  test('while the stage wakes, a service that is back goes on and one that is not stops', async () => {
    world.phase = 'waking';
    world.before = { services: sleptAll.services };
    world.args = { resourceName: 'api' };
    await stopsWith(
      commands.containerExec,
      'Stage `staging` is waking up, and its service `api` is not running yet.',
      `Wait until it is awake (about 5 min in all), then run this command again. \`${WAKE}\` waits for it.`
    );
    world.before = { instances: sleptAll.instances };
    await reaches(commands.containerExec, 'ecs service');
  });
});

describe('scripts', () => {
  test('a local script that connects to a stopped database', async () => {
    world.scripts = { seed: { type: 'local-script', properties: { executeCommand: 'seed', connectTo: ['db'] } } };
    world.args = { scriptName: 'seed' };
    await stopsWith(commands.scriptRun, 'Stage `staging` is asleep, so its database `db` is stopped.');
  });

  test('a bastion script needs the bastion; a local script without connectTo needs nothing', async () => {
    world.scripts = {
      onBastion: { type: 'bastion-script', properties: { executeCommand: 'ls' } },
      local: { type: 'local-script', properties: { executeCommand: 'ls' } }
    };
    world.args = { scriptName: 'onBastion' };
    await stopsWith(commands.scriptRun, 'Stage `staging` is asleep, so its bastion `bastion` is stopped.');
    world.args = { scriptName: 'local' };
    world.s3Reads = [];
    await reaches(commands.scriptRun, 'script');
    expect(world.s3Reads).toEqual([]);
  });

  test('a deployment script that connects to a stopped database stops before it is built', async () => {
    world.deploymentScripts = [{ name: 'migrate', connectTo: ['db'] }];
    world.args = { resourceName: 'migrate' };
    await stopsWith(commands.deploymentScriptRun, 'Stage `staging` is asleep, so its database `db` is stopped.');
    world.deploymentScripts = [{ name: 'migrate', connectTo: ['reportsDb'] }];
    await reaches(commands.deploymentScriptRun, 'deployment script function');
  });
});

describe('in a terminal', () => {
  test('after waking a bastion it waits for the SSM agent before the session starts', async () => {
    world.canAsk = true;
    world.agentOnline = [false, false, true];
    await reaches(commands.bastionSession, 'bastion session');
    expect(world.wakes).toBe(1);
    expect(world.agentPolls).toBe(3);
  });

  test('a woken bastion whose SSM agent does not connect stops the command with what to do', async () => {
    world.canAsk = true;
    world.args = { resourceName: 'reportsDb' };
    const error = await commands.bastionTunnel().catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'BASTION_AGENT_NOT_ONLINE' });
    expect((error as Error).message).toContain('bastion `bastion` (instance i-woken) did not connect');
    expect(world.reached).toEqual([]);
  });

  test('a role that may not read the SSM status goes on to the session, as before the check', async () => {
    world.canAsk = true;
    world.agentDenied = true;
    await reaches(commands.bastionSession, 'bastion session');
    expect(world.agentPolls).toBe(1);
  });

  test('a wake that stopped only a database does not ask SSM', async () => {
    world.canAsk = true;
    world.args = { resourceName: 'db', sql: 'select 1' };
    await reaches(commands.querySql, 'ssm /db');
    expect(world.agentPolls).toBe(0);
  });

  test('it offers to wake the stage, waits, reloads the stack and goes on', async () => {
    world.canAsk = true;
    world.args = { resourceName: 'db', sql: 'select 1' };
    await reaches(commands.querySql, 'ssm /db');
    expect(world.warnings).toEqual(['Stage `staging` is asleep, so its database `db` is stopped.']);
    expect(world.prompts).toEqual(['Wake stage staging now and wait for it (about 5 min)?']);
    expect(world.wakes).toBe(1);
    expect(world.refetches).toBe(1);
  });

  test('"no" stops the command with the wake command to run later', async () => {
    world.canAsk = true;
    world.answer = false;
    world.args = { resourceName: 'api', command: 'ls' };
    await stopsWith(
      commands.containerExec,
      'Stage `staging` is asleep, so its service `api` is stopped.',
      `Wake it with \`${WAKE}\` (about 5 min), then run this command again.`
    );
    expect(world.wakes).toBe(0);
  });
});

describe('a state record that cannot be read', () => {
  test('a failed read lets the command go on as before', async () => {
    world.stateRead = 'fails';
    world.args = { resourceName: 'api', command: 'ls' };
    await reaches(commands.containerExec, 'ecs service');
  });

  test('a read that does not answer lets the command go on after the limit', async () => {
    world.stateRead = 'hangs';
    guard.sleepCheckLimits.readMs = 50;
    world.args = { resourceName: 'api', command: 'ls' };
    const started = Date.now();
    await reaches(commands.containerExec, 'ecs service');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('findStoppedResources', () => {
  const state = (phase: PowerPhase, before: Partial<PowerBefore>) => ({ phase, before });
  test.each([
    ['awake, nothing stopped', state('awake', {}), ['api', 'db', 'bastion'], undefined],
    ['asleep, keepAwake database', state('asleep', sleptAll), ['reportsDb'], undefined],
    [
      'asleep, what the sleep stopped',
      state('asleep', sleptAll),
      ['db', 'db', 'reportsDb'],
      { phase: 'asleep', stopped: [{ resourceName: 'db', kind: 'database' }] }
    ],
    [
      'going to sleep, nothing listed yet: the settings targets count',
      state('going-to-sleep', {}),
      ['bastion'],
      { phase: 'going-to-sleep', stopped: [{ resourceName: 'bastion', kind: 'bastion' }] }
    ],
    ['asleep, a target the sleep left running', state('asleep', { instances: sleptAll.instances }), ['api'], undefined],
    [
      'awake with a wake that stopped half way',
      state('awake', { services: sleptAll.services }),
      ['api'],
      { phase: 'waking', stopped: [{ resourceName: 'api', kind: 'service' }] }
    ]
  ] as const)('%s', (_, featureState, needs, expected) => {
    expect(guard.findStoppedResources({ state: featureState, settings: power, needs: [...needs] })).toEqual(
      expected as never
    );
  });
});

describe('waitForBastionAgent', () => {
  const wait = (answers: boolean[], lines: string[] = []) =>
    guard.waitForBastionAgent({
      resourceName: 'bastion',
      instanceId: 'i-1',
      isOnline: async () => answers.shift() ?? false,
      info: (line) => lines.push(line)
    });

  test('an agent that is online already: no wait, no message', async () => {
    const lines: string[] = [];
    await wait([true], lines);
    expect(lines).toEqual([]);
  });

  test('an agent that connects after a while: one message, then on', async () => {
    const lines: string[] = [];
    await wait([false, false, false, true], lines);
    expect(lines).toEqual([
      'Waiting for the SSM agent of bastion bastion to connect. This usually takes under a minute.'
    ]);
  });

  test('an agent that never connects fails once the limit has passed', async () => {
    guard.bastionAgentWait.limitMs = 120_000;
    let clock = 0;
    const error = await guard
      .waitForBastionAgent({
        resourceName: 'bastion',
        instanceId: 'i-1',
        isOnline: async () => false,
        info: () => {},
        now: () => (clock += 30_000)
      })
      .catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({
      code: 'BASTION_AGENT_NOT_ONLINE',
      message:
        'The stage is awake, but the SSM agent of bastion `bastion` (instance i-1) did not connect within 2 minutes, so a session to it cannot start yet.'
    });
  });
});
