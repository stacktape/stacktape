import { describe, expect, test } from 'bun:test';
import { getStacktapeAppLabel, getStacktapeAppLabelProblem, isStacktapeAppDomain } from './domain-names';

describe('stacktape-app.com name format', () => {
  const accepted = [
    'myshop',
    'abc',
    'my-shop-2',
    '3d-printing',
    'a'.repeat(40),
    'shop-1234567', // 7 hex characters is not a hashed tail
    'shop-123456789', // 9 hex characters neither
    'shop-deadbeefx',
    'shop-a1b2' // the 4-character tail the registry adds on a collision
  ];
  test.each(accepted)('accepts %s', (label) => {
    expect(getStacktapeAppLabelProblem(label)).toBeUndefined();
  });

  const refused: [label: string, problem: string][] = [
    ['api.myshop', 'more than one part'],
    ['MyShop', 'lowercase letters, digits and hyphens'],
    ['my_shop', 'lowercase letters, digits and hyphens'],
    ['ab', '3 to 40 characters'],
    ['a'.repeat(41), '3 to 40 characters'],
    ['-shop', 'start and end with a letter or a digit'],
    ['shop-', 'start and end with a letter or a digit'],
    ['xn--shop', 'cannot start with `xn--`'],
    ['web-shop-production-deadbeef', '8 or 20 hex characters'],
    ['web-shop-production-c5dea6d84fd625d0c074', '8 or 20 hex characters']
  ];
  test.each(refused)('refuses %s', (label, problem) => {
    expect(getStacktapeAppLabelProblem(label)).toContain(problem);
  });

  test('a longer limit applies to names the registry assigns', () => {
    expect(getStacktapeAppLabelProblem('a'.repeat(63), { maxLength: 63 })).toBeUndefined();
    expect(getStacktapeAppLabelProblem('a'.repeat(64), { maxLength: 63 })).toContain('3 to 63 characters');
  });

  test('reads the label of a stacktape-app.com domain', () => {
    expect(isStacktapeAppDomain('myshop.stacktape-app.com')).toBe(true);
    expect(isStacktapeAppDomain('MyShop.Stacktape-App.com')).toBe(true);
    expect(isStacktapeAppDomain('stacktape-app.com')).toBe(false);
    expect(isStacktapeAppDomain('myshop.notstacktape-app.com')).toBe(false);
    expect(getStacktapeAppLabel('myshop.stacktape-app.com')).toBe('myshop');
    expect(getStacktapeAppLabel('api.myshop.stacktape-app.com')).toBe('api.myshop');
    expect(getStacktapeAppLabel('myshop.com')).toBeUndefined();
  });
});
