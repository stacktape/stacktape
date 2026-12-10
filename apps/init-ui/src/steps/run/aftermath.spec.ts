import { describe, expect, test } from 'bun:test';
import type { DeployModel } from '../../deploy-model';
import type { WizardState } from '../../session';
import { preparedText } from './aftermath';

const stateWith = (resources: Record<string, unknown>) => ({ composition: { resources } }) as unknown as WizardState;
const modelAt = (build: 'pending' | 'failed') =>
  ({ phases: [{ id: 'BUILD_AND_PACKAGE', status: build }] }) as unknown as DeployModel;

const database = { type: 'relational-database', properties: { masterUserPassword: "$Secret('shop-db.password')" } };

describe('what a deploy prepared before the app', () => {
  test('a generated database password counts as a secret that may remain', () => {
    expect(preparedText(stateWith({ database }), modelAt('failed'))).toBe(
      'Secrets ($0.40/month each) and build files prepared on AWS may still exist.'
    );
  });

  test('an app without secrets leaves at most its build files', () => {
    expect(preparedText(stateWith({ app: { type: 'function' } }), modelAt('failed'))).toBe(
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
