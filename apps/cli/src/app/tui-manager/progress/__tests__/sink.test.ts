import { beforeEach, describe, expect, test } from 'bun:test';
import { operationProgress } from '@application-services/operation-manager';
import { TuiStateSink } from '../sink';
import { tuiState } from '../state';
import { sessionElapsedMs } from '../types';

let sink: TuiStateSink;

beforeEach(() => {
  tuiState.reset();
  sink = new TuiStateSink();
});

const phaseEvents = (phaseId: string) =>
  tuiState.getSnapshot().phases.find((phase) => phase.id === phaseId)?.events ?? [];

describe('terminal state over the operation journal', () => {
  test('one activity keeps its ID from start to end', () => {
    sink.setPhase('BUILD_AND_PACKAGE');
    const packaging = operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging artifacts' });
    const running = phaseEvents('BUILD_AND_PACKAGE')[0];
    packaging.update({ note: '2 of 4' });
    packaging.succeed({ message: 'Packaged' });

    const finished = phaseEvents('BUILD_AND_PACKAGE')[0];
    expect(finished.id).toBe(running.id);
    expect(finished).toMatchObject({ status: 'success', additionalMessage: '2 of 4', finalMessage: 'Packaged' });
  });

  test('shows the steps of a group in its place, and no declared work that never began', () => {
    sink.setPhase('BUILD_AND_PACKAGE');
    const packaging = operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging workloads' });
    const api = packaging.declare({
      kind: 'PACKAGE_WORKLOAD',
      title: 'Packaging api',
      instance: 'api-default',
      subject: { resource: 'api' },
      group: true
    });
    packaging.declare({ kind: 'PACKAGE_WORKLOAD', title: 'Packaging worker', instance: 'worker', group: true });
    const build = api.child({ kind: 'BUILD_CODE', title: 'Building API' });
    build.output(['\u001b[31mbuild output\u001b[0m']);
    build.succeed({ message: 'API built' });

    const parent = phaseEvents('BUILD_AND_PACKAGE')[0];
    expect(parent.children).toHaveLength(1);
    expect(parent.children[0]).toMatchObject({
      eventType: 'BUILD_CODE',
      instanceId: 'api-default',
      subject: { resource: 'api' },
      status: 'success',
      finalMessage: 'API built',
      outputLines: ['build output']
    });
  });

  test('strips all terminal control sequences before state replay', () => {
    const userData = operationProgress.start({ kind: 'LOAD_USER_DATA', title: '\u001b[1mLoading\u001b[0m user data' });
    userData.succeed({ message: 'User: \u001b]8;;https://example.com\u0007Ada\u001b]8;;\u0007' });
    const event = tuiState.getSnapshot().phases[0].events[0];
    expect(event.description).toBe('Loading user data');
    expect(event.finalMessage).toBe('User: Ada');
  });

  test('derives stack progress from the stack records, also after the operation ends', () => {
    sink.setPhase('DEPLOY');
    const stack = operationProgress.start({ kind: 'UPDATE_STACK', title: 'Updating stack' });
    operationProgress.stackOperation(stack, 'update', [
      { logicalId: 'ApiFunction', type: 'AWS::Lambda::Function', action: 'UPDATE', owner: 'api' },
      { logicalId: 'ApiRole', type: 'AWS::IAM::Role', action: 'CREATE', owner: 'api' }
    ]);
    operationProgress.stackResource(stack, { logicalId: 'ApiRole', action: 'CREATE', status: 'complete' });
    stack.succeed();
    expect(phaseEvents('DEPLOY')[0].data).toMatchObject({
      kind: 'cloudformation-progress',
      stackAction: 'update',
      completedCount: 1,
      totalPlanned: 2,
      changeCounts: { created: 1, updated: 1, deleted: 0 }
    });
  });

  test('keeps repeated lifecycles as distinct stable activities', () => {
    operationProgress.start({ kind: 'FETCH_STACK_DATA', title: 'First fetch' }).succeed();
    operationProgress.start({ kind: 'FETCH_STACK_DATA', title: 'Second fetch' }).succeed();
    const events = tuiState.getSnapshot().phases[0].events;
    expect(events).toHaveLength(2);
    expect(events[0].id).not.toBe(events[1].id);
  });

  test('marks every active phase and activity as errored on fatal failure', () => {
    sink.setPhase('UPLOAD');
    operationProgress.start({ kind: 'UPLOAD_IMAGE', title: 'Uploading image' });
    sink.markAllRunningAsErrored();
    const state = tuiState.getSnapshot();
    expect(state.phases.find((phase) => phase.id === 'UPLOAD')?.status).toBe('error');
    expect(phaseEvents('UPLOAD')[0].status).toBe('error');
  });
});

describe('session clock input pause', () => {
  test('excludes time spent waiting on a prompt', async () => {
    const before = Date.now();
    tuiState.setActivePrompt({ type: 'confirm', message: 'Deploy?' });
    await new Promise((resolve) => setTimeout(resolve, 12));
    tuiState.clearActivePrompt();
    const state = tuiState.getSnapshot();
    expect(state.inputPausedMs).toBeGreaterThanOrEqual(8);
    expect(sessionElapsedMs(state, Date.now())).toBeLessThan(Date.now() - before);
  });
});
