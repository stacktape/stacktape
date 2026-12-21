import { describe, expect, test } from 'bun:test';
import { type CliError, ExpectedError } from '@utils/errors';
import { normalizeCliError } from './index';

describe('normalizeCliError', () => {
  test('puts the plain explanation of a raw AWS failure first, once, and keeps the message', () => {
    const message =
      'Stack action update failed.\n\n  \u001B[31m1.\u001B[39m ApiLambda (in api)\n     Unzipped size must be smaller than 262144000 bytes\n';
    const error = new ExpectedError('STACK', message, ['You can monitor stack rollback progress in the AWS console.']);

    normalizeCliError(error);
    const normalized = normalizeCliError(error) as CliError;

    expect(normalized.message).toBe(message);
    expect(normalized.hints).toHaveLength(2);
    expect(normalized.hints[0]).toStartWith("Function `api` is over AWS Lambda's 250 MB unzipped limit");
    expect(normalized.hints[0]).toContain('https://docs.stacktape.com/packaging/function/js-bundle#');
    expect(normalized.hints[1]).toBe('You can monitor stack rollback progress in the AWS console.');
  });

  test('leaves an error no rule recognizes as it was', () => {
    const error = new ExpectedError('CONFIG', 'Resource `api` is not defined.', 'Check the resource name.');
    expect((normalizeCliError(error) as CliError).hints).toEqual(['Check the resource name.']);
  });
});

// A dev agent that failed with an error without a message reported only "Unknown error" (PR #638 canary). The name,
// code, wrapped errors and the place it was thrown say what failed.
test('an error without a message is reported by what else it carries, never as an unknown error', () => {
  const socketError = Object.assign(new Error(''), { code: 'ECONNRESET' });
  expect(normalizeCliError(socketError).message).toMatch(/^Error \(ECONNRESET\) without a message, thrown at /);
  const connectError = new AggregateError(
    [new Error('connect ECONNREFUSED 10.0.0.1:443'), new Error('connect ENETUNREACH ::1:443')],
    ''
  );
  expect(normalizeCliError(connectError).message).toStartWith(
    'AggregateError without a message: connect ECONNREFUSED 10.0.0.1:443; connect ENETUNREACH ::1:443'
  );
  expect(normalizeCliError(new Error('plain')).message).toBe('plain');
});
