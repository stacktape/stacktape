import { expect, test } from 'bun:test';
import { getLambdaUrlAllowedMethods } from './utils';

test('function URL CORS leaves out OPTIONS, which AWS rejects and function URLs answer themselves', () => {
  expect(getLambdaUrlAllowedMethods(['GET', 'POST', 'OPTIONS'])).toEqual(['GET', 'POST']);
  expect(getLambdaUrlAllowedMethods(['GET', 'GET', 'DELETE'])).toEqual(['GET', 'DELETE']);
});

test('a wildcard stays a single method so the list fits the six-item limit', () => {
  expect(getLambdaUrlAllowedMethods(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', '*'])).toEqual(['*']);
});
