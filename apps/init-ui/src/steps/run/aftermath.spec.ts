import { describe, expect, test } from 'bun:test';
import type { DeployModel } from '../../deploy-model';
import type { WizardState } from '../../session';
import { preparedText } from './aftermath';

type Resources = NonNullable<WizardState['composition']>['resources'];

const stateWith = (resources: Resources): WizardState => ({
  phase: 'reviewing',
  projectName: 'shop',
  timeline: [],
  answers: {},
  composition: { resources, provenance: {}, gaps: [], unsetSettings: [], deployable: true }
});
const modelAt = (build: 'pending' | 'failed'): DeployModel => ({
  phases: [{ id: 'BUILD_AND_PACKAGE', label: 'Building your code', status: build }],
  activities: new Map(),
  roots: [],
  resources: [],
  notices: [],
  log: []
});

const database = { type: 'relational-database', properties: { masterUserPassword: "$Secret('shop-db.password')" } };

describe('what a deploy prepared before the app', () => {
  test('a generated database password counts as a secret that may remain', () => {
    expect(preparedText(stateWith({ database }), modelAt('failed'))).toBe(
      'Secrets ($0.40/month each) and build files prepared on AWS may still exist.'
    );
  });

  test('an app without secrets leaves at most its build files', () => {
    expect(preparedText(stateWith({ app: { type: 'function', properties: {} } }), modelAt('failed'))).toBe(
      'Build files prepared on AWS may still exist.'
    );
  });

  test('before the build there are no build files', () => {
    expect(preparedText(stateWith({ database }), modelAt('pending'))).toBe(
      'Secrets ($0.40/month each) prepared on AWS may still exist.'
    );
    expect(preparedText(stateWith({}), modelAt('pending'))).toBeUndefined();
  });
});
