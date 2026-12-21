import { expect, test } from 'bun:test';
import { getIdentityProviderResource } from './utils';

// The config schema accepts SAML and SignInWithApple, but Stacktape has no provider details for them.
test('stops with a clear error for an identity provider type Stacktape cannot create', () => {
  expect(() =>
    getIdentityProviderResource({ type: 'SAML', clientId: 'client-id', clientSecret: 'client-secret' }, 'myPool')
  ).toThrow('Stacktape cannot create an identity provider of type SAML.');
});
