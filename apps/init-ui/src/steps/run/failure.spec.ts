import { describe, expect, it } from 'bun:test';
import { buildDeployModel, type DeployRecord } from '../../deploy-model';
import type { WizardState } from '../../session';
import { aftermathOf, leftBehind } from './aftermath';
import { changeExcerpt, configExcerpt, errorLines, failedPartOf, failureStory } from './failure';

type Deployment = NonNullable<WizardState['deployment']>;

const failedWith = (code: string): Deployment => ({
  stage: 'dev',
  region: 'eu-west-1',
  status: 'failed',
  commandLine: 'stacktape deploy',
  lines: [],
  events: [],
  outcome: { ok: false, code, message: 'it failed' }
});

const reached = (...phases: string[]) =>
  buildDeployModel(
    phases.map((phase): DeployRecord => ({ type: 'phase', id: phase, phase, status: 'running' })),
    { stopped: 'failed' }
  );

describe('what a failed deploy leaves on AWS', () => {
  it('is nothing when it stopped before AWS was asked for anything', () => {
    const model = reached('INITIALIZE', 'BUILD_AND_PACKAGE');
    expect(aftermathOf(failedWith('STACK_ERROR'), model, false)).toBe('nothing');
  });

  it('is removed after a first deploy and put back after an update', () => {
    const model = reached('INITIALIZE', 'DEPLOY');
    const failed = failedWith('STACK_ERROR');
    expect(aftermathOf(failed, model, false)).toBe('removed');
    expect(aftermathOf(failed, model, true)).toBe('restored');
  });

  it('is the running app when only a step after the deploy failed', () => {
    const model = reached('INITIALIZE', 'DEPLOY', 'POST_DEPLOY');
    expect(aftermathOf(failedWith('AFTER_DEPLOY_HOOK_FAILED'), model, false)).toBe('live');
  });

  it('is unknown when nothing watched AWS to the end, so the page does not promise there is no bill', () => {
    const model = reached('INITIALIZE', 'DEPLOY');
    expect(aftermathOf(failedWith('USER_INTERRUPTION'), model, false)).toBe('unknown');
  });
});

describe('a repair that stopped with stacktape init', () => {
  const repairing = (deployment: Partial<Deployment>) =>
    ({ deployment: { ...failedWith('STACK_ERROR'), status: 'repairing', ...deployment } }) as WizardState;

  it('leaves a failed attempt', () => {
    expect(leftBehind(repairing({ repairStep: 'reading' })).deployment).toMatchObject({ status: 'failed' });
  });

  it('leaves the change the agent made, which no deploy has tried', () => {
    const fix = { attempt: 1, applied: true, changedResources: ['app'] };
    expect(leftBehind(repairing({ repairStep: 'waiting', repairs: [fix] })).deployment).toMatchObject({
      status: 'failed',
      repairs: [{ ...fix, needsApproval: true }]
    });
  });

  it('changes nothing about a deploy that nothing was repairing', () => {
    const state = { deployment: failedWith('STACK_ERROR') } as WizardState;
    expect(leftBehind(state)).toBe(state);
  });
});

describe('what a repair changed', () => {
  it('is each line the file no longer has, then the one it has instead', () => {
    const change = changeExcerpt([
      { line: 14, removed: ['        instanceSize: db.t4g.small'], added: ['        instanceSize: db.t4g.medium'] },
      { line: 20, removed: [], added: ['      connectTo:', '        - mainDatabase'] }
    ]);
    expect(change?.more).toBe(0);
    expect(change?.lines).toEqual([
      { text: '  instanceSize: db.t4g.small', isMarked: false, isRemoved: true },
      { number: 14, text: '  instanceSize: db.t4g.medium', isMarked: true },
      { number: 20, text: 'connectTo:', isMarked: true },
      { number: 21, text: '  - mainDatabase', isMarked: true }
    ]);
    expect(changeExcerpt([])).toBeUndefined();
  });
});

describe('the error as the page shows it', () => {
  it('leaves out the wrapper, the numbering and the request IDs', () => {
    expect(
      errorLines(
        'Stack action create failed.\n\n1. app\n     Resource AppService: Invalid size (RequestToken: 1a-2b, HandlerErrorCode: InvalidRequest)\n     Pick another.'
      )
    ).toEqual(['Resource AppService: Invalid size', 'Pick another.']);
  });

  it('names the part of the app that failed, when the file has it', () => {
    const resources = { app: { type: 'web-service', properties: {} } } as never;
    expect(failedPartOf('Stack action create failed.\n\n1. app\n  no', resources)).toBe('app');
    expect(failedPartOf('1. somethingElse', resources)).toBeUndefined();
  });

  // The texts of two real deploys of 18 Dec 2026: the CLI named no resource then, and names it now.
  it('names the service whose container could not reach its database, with or without a name in the entry', () => {
    const resources = {
      mainDatabase: { type: 'relational-database', properties: {} },
      tasksApi: { type: 'web-service', properties: {} }
    };
    const rest =
      '\n\nContainer service-container exited with code 1\n\nLast logs before exit:\n  20:10:53 Error: connect ECONNREFUSED 127.0.0.1:5432\n\nhttps://console.aws.amazon.com/ecs/v2/clusters/tasks-api-dev-tasksApi-cluster/tasks/564a/configuration Task details';
    const unnamed = `Stack action create failed.\n\n  1.\n     Service failed to start${rest}`;
    const named = `Stack action create failed.\n\n  1. tasksApi\n     Service tasksApi failed to start${rest}`;
    expect(failureStory(unnamed, resources)?.part).toBe('tasksApi');
    expect(failureStory(named, resources)?.part).toBe('tasksApi');
    expect(failedPartOf(unnamed, resources)).toBeUndefined();
    expect(failedPartOf(named, resources)).toBe('tasksApi');
    expect(errorLines(named)[0]).toBe('Service tasksApi failed to start');
  });

  it('finds the lines of the file the fix is about', () => {
    const lines = configExcerpt('resources:\n  app:\n    environment:\n      - name: URL\n        value: x\n', ['URL']);
    expect(lines?.filter((line) => line.isMarked).map((line) => line.number)).toEqual([4, 5]);
  });
});
