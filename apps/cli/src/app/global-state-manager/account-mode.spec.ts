import { expect, test } from 'bun:test';
import { consoleOnlyReason, consoleSignInRequiredError, localSessionUserId } from './account-mode';

test.each([
  ['deploy', {}, undefined],
  ['delete', {}, undefined],
  ['logs', {}, undefined],
  ['secret:get', {}, undefined],
  ['dev', {}, undefined],
  ['deploy', { runner: 'ec2' }, 'remote runners run in the Stacktape Console'],
  ['org:list', {}, 'organizations are kept in the Stacktape Console'],
  ['info:whoami', {}, 'it shows your Stacktape Console user and organization'],
  ['incidents', {}, 'incidents are kept in the Stacktape Console']
] as const)('%s %p', (command, args, expected) => {
  expect(consoleOnlyReason({ command, args })).toBe(expected);
});

test('`cost` says what it does, that a free account is enough, and how to sign in', () => {
  const error = consoleSignInRequiredError({
    invocation: 'cost',
    reason: consoleOnlyReason({ command: 'cost', args: {} })!
  });
  expect(error.code).toBe('CONSOLE_SIGN_IN_REQUIRED');
  expect(error.message).toBe(
    'stacktape cost needs the Stacktape Console, because the rules that find savings on your deployed stages run there. A free account is enough, and you do not have to connect an AWS account.'
  );
  expect(error.hints[0]).toBe('Sign in with `stacktape login`, or set STACKTAPE_API_KEY in CI.');
});

test.each([
  [{ userId: 'user-123', installId: '0b9c1c3e-8f5d-4a52-9d55-3b0b6f4b2a10' }, 'user-123'],
  [{ installId: '0b9c1c3e-8f5d-4a52-9d55-3b0b6f4b2a10' }, 'install-0b9c1c3e-8f5d-4a52-9d55-3b0b6f4b2a10']
])('a session without a Console user still has a valid AWS role session name: %p', (input, expected) => {
  const id = localSessionUserId(input);
  expect(id).toBe(expected);
  // AWS role session names: 2 to 64 characters of [\w+=,.@-].
  expect(`local-assume-by-${id}`).toMatch(/^[\w+=,.@-]{2,64}$/);
});
