import { expect, test } from 'bun:test';
import { addressChange, allowedStep, furthestStep, pathFor, screenFor, stepFromAddress } from './navigation';
import type { WizardState } from './session';

const started: WizardState = { phase: 'ready', projectName: 'shop', timeline: [], answers: {} };
const proposed: WizardState = {
  ...started,
  phase: 'reviewing',
  composition: {
    resources: { app: { type: 'nextjs-web', properties: {} } },
    provenance: {},
    gaps: [],
    unsetSettings: [],
    deployable: true
  }
};
const saved: WizardState = {
  ...proposed,
  configFile: { path: '/shop/stacktape.yml', filename: 'stacktape.yml', format: 'yaml' }
};
const deployment = (status: 'running' | 'repairing' | 'succeeded' | 'failed'): WizardState => ({
  ...saved,
  deployment: { status, stage: 'dev', region: 'eu-west-1', commandLine: '', events: [], lines: [] }
});
const statuses = (state: WizardState, step: Parameters<typeof pathFor>[1]) =>
  pathFor(state, step, () => {})
    .stops.map((stop) => `${stop.status}${stop.onSelect === undefined ? '' : '*'}`)
    .join(' ');

test('a page without a step in its address opens where the run is', () => {
  expect(furthestStep(started)).toBe('analyze');
  expect(furthestStep(proposed)).toBe('review');
  expect(furthestStep(saved)).toBe('deploy');
  expect(furthestStep(deployment('running'))).toBe('run');
  expect(stepFromAddress(saved, '')).toBe('deploy');
  expect(stepFromAddress(saved, '#token=abc')).toBe('deploy');
});

test('a reload stays on the step its address names', () => {
  expect(stepFromAddress(saved, '#review')).toBe('review');
  expect(stepFromAddress(deployment('running'), '#review')).toBe('review');
});

test('a step the session does not allow opens the nearest one it does', () => {
  expect(allowedStep(started, 'deploy')).toBe('analyze');
  expect(allowedStep(proposed, 'run')).toBe('review');
  // A deploy that runs or has succeeded is not set up again; one that failed is.
  expect(allowedStep(deployment('running'), 'deploy')).toBe('run');
  expect(allowedStep(deployment('succeeded'), 'deploy')).toBe('run');
  expect(allowedStep(deployment('failed'), 'deploy')).toBe('deploy');
  // Another analysis would replace what was deployed.
  expect(allowedStep(proposed, 'analyze')).toBe('analyze');
  expect(allowedStep(deployment('failed'), 'analyze')).toBe('review');
});

test('going forward never saves a file: Deploy opens by its address only with one', () => {
  expect(stepFromAddress(proposed, '#deploy')).toBe('review');
  expect(stepFromAddress(saved, '#deploy')).toBe('deploy');
  // On Deploy itself a changed region drops the saved file for a moment, and the page stays.
  expect(allowedStep(proposed, 'deploy')).toBe('deploy');
});

test('Back returns from a step that was gone on to, and a deploy takes the place of the Deploy step', () => {
  expect(addressChange('#analyze', 'review')).toBe('push');
  expect(addressChange('#review', 'deploy')).toBe('push');
  expect(addressChange('#deploy', 'run')).toBe('replace');
  expect(addressChange('#review', 'run')).toBe('push');
  expect(addressChange('#deploy', 'analyze')).toBe('replace');
  expect(addressChange('', 'review')).toBe('replace');
  expect(addressChange('#review', 'review')).toBe('none');
});

test('the header shows how far the run is, and every step that can be opened is a button', () => {
  expect(statuses(started, 'analyze')).toBe('current pending pending pending');
  expect(statuses({ ...started, phase: 'analysing' }, 'analyze')).toBe('working pending pending pending');
  expect(statuses({ ...started, phase: 'failed' }, 'analyze')).toBe('failed pending pending pending');
  expect(statuses(saved, 'deploy')).toBe('done* done* current pending');
  // Back on Review: Deploy can be opened again.
  expect(statuses(saved, 'review')).toBe('done* done current* pending');
  expect(statuses(deployment('running'), 'review')).toBe('done done working* pending');
  // A failed deploy stays red, and reachable.
  expect(statuses(deployment('failed'), 'review')).toBe('done done failed* pending');
  expect(statuses(deployment('succeeded'), 'run')).toBe('done done* done current');
  expect(pathFor(deployment('running'), 'review', () => {}).shown).toBe(1);
});

test('an analysis that failed the second time shows its failure on Analyze and leaves the proposal on Review', () => {
  const failedAgain: WizardState = { ...proposed, phase: 'failed' };
  expect(screenFor(failedAgain, allowedStep(failedAgain, 'analyze'))).toBe('analyze-failed');
  expect(screenFor(failedAgain, allowedStep(failedAgain, 'review'))).toBe('review');
});

test('a project without an app has no Review to open', () => {
  const empty: WizardState = { ...proposed, composition: { ...proposed.composition!, resources: {} } };
  expect(screenFor(empty, allowedStep(empty, 'review'))).toBe('empty');
});
