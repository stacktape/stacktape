import { describe, expect, test } from 'bun:test';
import { identityFrom } from './stacktape-account';

describe('the identity the wizard shows after signing in', () => {
  test('is read from the result `info:whoami --agent` prints', () => {
    // The shape of a real result event's data, reduced to the fields that matter here.
    const data = {
      result: {
        user: { id: 'user-1', name: 'Jane Doe', email: 'jane@acme.test' },
        organization: { id: 'org-1', name: 'Acme' },
        role: 'Owner',
        isAwsAccountScoped: false,
        connectedAwsAccounts: [
          { id: 'connection-1', name: 'production', awsAccountId: '111111111111', state: 'ACTIVE' },
          // A connection that was started and never finished.
          { id: 'connection-2', name: 'dev', awsAccountId: '222222222222', state: 'PENDING' }
        ]
      }
    };

    expect(identityFrom(data)).toEqual({
      email: 'jane@acme.test',
      organization: 'Acme',
      userId: 'user-1',
      organizationId: 'org-1',
      connectedAwsAccountIds: ['111111111111']
    });
    // A user who sees only some of the organization's accounts: one that is missing may still be connected.
    expect(identityFrom({ result: { ...data.result, isAwsAccountScoped: true } })).not.toHaveProperty(
      'connectedAwsAccountIds'
    );
  });

  test.each([
    [undefined],
    [null],
    ['text'],
    [{}],
    [{ result: null }],
    [{ result: { user: 'jane', organization: 7 } }],
    [{ result: { user: { email: '' }, organization: { name: '' } } }],
    // The fields at the top level are not where the CLI puts them.
    [{ user: { email: 'jane@acme.test' }, organization: { name: 'Acme' } }]
  ])('is empty for %j', (data) => {
    expect(identityFrom(data)).toEqual({});
  });
});
