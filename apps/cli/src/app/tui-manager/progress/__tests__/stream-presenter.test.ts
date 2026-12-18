import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { operationProgress, operationSession } from '@application-services/operation-manager';
import { stripAnsi, visibleWidth } from '../../format/text';
import { glyphs } from '../../ui/glyphs';
import { StreamPresenter } from '../stream-presenter';

const originalWrite = process.stdout.write.bind(process.stdout);
let output = '';

beforeEach(() => {
  output = '';
  operationSession.reset({ preset: 'deploy', showPhaseHeaders: true });
  process.stdout.write = ((chunk: string | Uint8Array) => {
    output += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
});

afterEach(() => {
  process.stdout.write = originalWrite as typeof process.stdout.write;
});

const plainOutput = () => stripAnsi(output);

describe('StreamPresenter', () => {
  test('prints durable output once and keeps active work transient', () => {
    const presenter = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    presenter.start();
    operationSession.setPhase('BUILD_AND_PACKAGE');
    const packaging = operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging artifacts' });
    packaging.output(['bundler output']);
    packaging.succeed({ message: 'Packaged' });
    presenter.stop();

    const text = plainOutput();
    expect(text).toContain('── Build & Package ──');
    expect(text).toContain('bundler output');
    expect(text).toContain('✓ Packaging artifacts');
    expect(text.match(/✓ Packaging artifacts/g)).toHaveLength(1);
  });

  test('replays only records after the handoff cursor', () => {
    const first = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    first.start();
    operationProgress
      .start({ kind: 'LOAD_CONFIG_FILE', title: 'Loading config' })
      .succeed({ message: 'Loaded config' });
    const cursor = first.stop();
    output = '';

    operationProgress.start({ kind: 'LOAD_USER_DATA', title: 'Loading user' }).succeed({ message: 'Loaded user' });
    const second = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    second.start(cursor);
    second.stop();

    const text = plainOutput();
    expect(text).not.toContain('Loading config');
    expect(text).toContain('✓ Loading user');
  });

  test('uses the workload label on generic finished child activities', () => {
    const presenter = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    presenter.start();
    const packaging = operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging workloads' });
    const api = packaging.declare({
      kind: 'PACKAGE_WORKLOAD',
      title: 'Packaging api',
      instance: 'api-default',
      subject: { resource: 'api' },
      group: true
    });
    packaging.declare({ kind: 'PACKAGE_WORKLOAD', title: 'Packaging worker', instance: 'worker', group: true });
    api
      .child({ kind: 'BUILD_CODE', title: 'Identifying shared resources', label: 'api' })
      .succeed({ message: 'Lambda bundle · 46.1 KB (12.1 KB zipped) · 1 shared layer' });
    packaging.succeed({ message: 'Packaged 1 workload' });
    presenter.stop();

    const text = plainOutput();
    expect(text).toContain('✓ api — Lambda bundle · 46.1 KB (12.1 KB zipped) · 1 shared layer');
    expect(text).not.toContain('✓ Identifying shared resources');
    // Groups and declared work that never began are not lines of their own.
    expect(text).not.toContain('Packaging api');
    expect(text).not.toContain('Packaging worker');
  });

  test('groups script output, retains safe color, and removes cursor controls', () => {
    const presenter = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    presenter.start();
    const script = operationProgress.start({
      kind: 'RUN_SCRIPT',
      title: 'Running script (beforeDeploy hook) migrateDb',
      instance: 'beforeDeploy-migrateDb',
      label: 'migrateDb',
      detail: { kind: 'script', name: 'migrateDb', trigger: 'beforeDeploy', target: 'local' }
    });
    script.output(['\u001b[31mPrisma migration\u001b[0m\u001b[2J\rcursor rewrite'], 'stdout');
    script.succeed({ message: 'Script migrateDb finished' });
    presenter.stop();

    const outputRecord = operationSession.journal.replay().find((record) => record.type === 'activity-output');
    expect(outputRecord?.type === 'activity-output' ? outputRecord.lines : []).toEqual([
      '\u001b[31mPrisma migration\u001b[0mcursor rewrite'
    ]);
    expect(outputRecord?.type === 'activity-output' ? outputRecord.lines.join('') : '').not.toContain('\r');
    expect(plainOutput()).toContain('┌ migrateDb  beforeDeploy hook');
    expect(plainOutput()).toContain('│ [migrateDb] Prisma migration');
    expect(plainOutput()).toContain('└ ✓ migrateDb finished');
    expect(
      operationSession.store.getSnapshot().activities[operationSession.store.getSnapshot().activityOrder[0]].outputLines
    ).toEqual(['Prisma migrationcursor rewrite']);
  });

  test('renders CloudFormation milestones and a counted final summary from the stack records', () => {
    const presenter = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    presenter.start();
    operationSession.setPhase('DEPLOY');
    const stack = operationProgress.start({ kind: 'UPDATE_STACK', title: 'Deploying infrastructure' });
    const planned = [
      { logicalId: 'ApiRole', action: 'CREATE' as const },
      ...['A', 'B', 'C', 'D', 'E'].map((name) => ({ logicalId: `Updated${name}`, action: 'UPDATE' as const })),
      { logicalId: 'ApiLambdaFunction', action: 'UPDATE' as const },
      { logicalId: 'OldQueue', action: 'DELETE' as const }
    ];
    operationProgress.stackOperation(stack, 'update', planned);
    for (const { logicalId, action } of planned.slice(0, 6)) {
      operationProgress.stackResource(stack, { logicalId, action, status: 'complete' });
    }
    operationProgress.stackResource(stack, { logicalId: 'OldQueue', action: 'DELETE', status: 'complete' });
    stack.update({ note: 'Progress: 7/8' });
    operationProgress.stackResource(stack, {
      logicalId: 'ApiLambdaFunction',
      resourceType: 'AWS::Lambda::Function',
      action: 'UPDATE',
      status: 'complete'
    });
    stack.update({ note: 'Progress: 8/8' });
    stack.succeed({ message: 'Deployment successful.' });
    presenter.stop();

    const text = plainOutput();
    expect(text).toContain('8/8 resources complete — ApiLambdaFunction');
    expect(text).toContain('✓ CloudFormation update — 8/8 resources · 1 created · 6 updated · 1 deleted');
  });

  test('advances the spinner without journal updates', async () => {
    const presenter = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    presenter.start();
    operationProgress.start({ kind: 'UPDATE_STACK', title: 'Deploying infrastructure' });
    await new Promise((resolve) => setTimeout(resolve, 190));
    presenter.stop();

    const frames = glyphs.spinnerFrames.filter((frame) => plainOutput().includes(frame));
    expect(frames.length).toBeGreaterThan(1);
  });

  test('buffers journal records while an inherited child owns the terminal', () => {
    const presenter = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    presenter.start();
    const script = operationProgress.start({
      kind: 'RUN_SCRIPT',
      title: 'Running interactive child',
      label: 'child-shell'
    });
    presenter.suspendTerminal();
    const outputAtLeaseStart = output;

    script.output(['must wait'], 'stdout');
    script.succeed({ message: 'Script child-shell finished' });
    expect(output).toBe(outputAtLeaseStart);

    presenter.resumeTerminal();
    presenter.stop();
    expect(plainOutput()).toContain('must wait');
    expect(plainOutput()).toContain('└ ✓ child-shell finished');
  });

  test('keeps every transient row narrower than the terminal', () => {
    const columnsDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 28 });
    const presenter = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    try {
      presenter.start();
      operationProgress.start({
        kind: 'BUILD_CODE',
        title: 'Building an extremely long workload description that must never wrap'
      });
      const lines = (
        presenter as unknown as {
          activeLines(): string[];
        }
      ).activeLines();
      expect(lines.every((line) => visibleWidth(line) <= 27)).toBe(true);
    } finally {
      presenter.stop();
      if (columnsDescriptor) Object.defineProperty(process.stdout, 'columns', columnsDescriptor);
      else Reflect.deleteProperty(process.stdout, 'columns');
    }
  });

  test('wraps its own lines at spaces to the terminal, but never the output of a workload or command', () => {
    const descriptors = {
      columns: Object.getOwnPropertyDescriptor(process.stdout, 'columns'),
      isTTY: Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    };
    Object.defineProperty(process.stdout, 'columns', { configurable: true, value: 41 });
    Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
    const presenter = new StreamPresenter({ onToggle: () => {}, onCancel: () => {} });
    const logLine = '[release api] A migration failed to apply. New migrations cannot be applied.';
    try {
      presenter.start();
      operationSession.message('info', 'Tip: its fixed cost would be about $15/mo instead of $31/mo.');
      operationProgress
        .start({ kind: 'LOAD_AWS_CREDENTIALS', title: 'Loading AWS credentials' })
        .succeed({ message: 'AWS credentials loaded for AWS account 123456789012' });
      operationProgress
        .start({ kind: 'RUN_RELEASE_COMMAND', title: 'Running release command' })
        .output([logLine], 'stdout');
    } finally {
      presenter.stop();
      for (const [name, descriptor] of Object.entries(descriptors)) {
        if (descriptor) Object.defineProperty(process.stdout, name, descriptor);
        else Reflect.deleteProperty(process.stdout, name);
      }
    }

    const lines = plainOutput().split('\n');
    expect(lines).toContain(`${glyphs.info} Tip: its fixed cost would be about`);
    expect(lines).toContain('  $15/mo instead of $31/mo.');
    expect(lines).toContain(`${glyphs.success} Loading AWS credentials — AWS`);
    expect(lines.some((line) => line.startsWith('  credentials loaded for AWS account'))).toBe(true);
    expect(lines.some((line) => line.endsWith(logLine))).toBe(true);
  });
});
