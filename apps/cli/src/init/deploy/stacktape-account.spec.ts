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
          { id: 'a', name: 'production', awsAccountId: '111111111111', state: 'ACTIVE', connectionMode: 'PRIVILEGED' },
          // Connected for costs and alerts only: deploys there need this machine's own AWS credentials.
          { id: 'b', name: 'legacy', awsAccountId: '222222222222', state: 'ACTIVE', connectionMode: 'BASIC' },
          // Connections that were started and never finished, before and after AWS said which account it is.
          { id: 'c', name: 'half-done', state: 'PENDING', connectionMode: 'PRIVILEGED' },
          { id: 'd', name: 'dev', awsAccountId: '333333333333', state: 'PENDING', connectionMode: 'PRIVILEGED' }
        ]
      }
    };

    expect(identityFrom(data)).toEqual({
      email: 'jane@acme.test',
      organization: 'Acme',
      userId: 'user-1',
      organizationId: 'org-1',
      connectedAwsAccounts: [
        { name: 'production', awsAccountId: '111111111111', isManaged: true },
        { name: 'legacy', awsAccountId: '222222222222', isManaged: false }
      ]
    });
  });

  test('says when no AWS account is connected, and when the user sees only some of them', () => {
    const result = { user: { id: 'user-1' }, organization: { id: 'org-1', name: 'Acme' }, connectedAwsAccounts: [] };
    expect(identityFrom({ result }).connectedAwsAccounts).toEqual([]);
    expect(identityFrom({ result })).not.toHaveProperty('isAwsAccountScoped');
    // One that is missing may still be connected.
    expect(identityFrom({ result: { ...result, isAwsAccountScoped: true } }).isAwsAccountScoped).toBe(true);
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
