/**
 * A local fake of the two IAM Identity Center services the sign-in talks to: SSO OIDC (`/client/register`,
 * `/device_authorization`, `/token`) and the SSO portal (`/assignment/accounts`, `/assignment/roles`). It answers the
 * real AWS SDK clients, so the tests exercise the same requests and errors AWS sends.
 */

import { valueAt } from '../../tests/value-at';

type Approval = 'pending' | 'approved' | 'denied' | 'expired';

export type FakeIdentityCenter = {
  url: string;
  /** What the person does in the browser: approve, deny, or let the code expire. */
  setApproval: (approval: Approval) => void;
  /** Refresh tokens AWS still accepts; others get `InvalidGrantException`. */
  validRefreshTokens: Set<string>;
  calls: string[];
  accounts: Array<{ accountId: string; accountName: string; emailAddress: string; roles: string[] }>;
  /** Seconds before the access tokens it issues expire. */
  tokenLifetimeSeconds: number;
  stop: () => void;
};

export const startFakeIdentityCenter = (): FakeIdentityCenter => {
  let approval: Approval = 'pending';
  let issued = 0;
  const fake: FakeIdentityCenter = {
    url: '',
    stop: () => {},
    setApproval: (next) => {
      approval = next;
    },
    validRefreshTokens: new Set(),
    calls: [],
    accounts: [
      {
        accountId: '111111111111',
        accountName: 'Production',
        emailAddress: 'prod@example.com',
        roles: ['AdministratorAccess', 'ReadOnly']
      },
      { accountId: '222222222222', accountName: 'Development', emailAddress: 'dev@example.com', roles: ['Developer'] }
    ],
    tokenLifetimeSeconds: 3600
  };
  const error = (type: string, status = 400) =>
    new Response(JSON.stringify({ error: type, error_description: type }), {
      status,
      headers: { 'content-type': 'application/json', 'x-amzn-errortype': type }
    });
  const json = (body: unknown) => Response.json(body);
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      const url = new URL(request.url);
      fake.calls.push(url.pathname);
      if (url.pathname === '/client/register') {
        return json({
          clientId: `client-${fake.calls.length}`,
          clientSecret: 'fake-client-secret',
          clientIdIssuedAt: Math.floor(Date.now() / 1000),
          clientSecretExpiresAt: Math.floor(Date.now() / 1000) + 90 * 86_400
        });
      }
      if (url.pathname === '/device_authorization') {
        return json({
          deviceCode: 'fake-device-code',
          userCode: 'ABCD-EFGH',
          verificationUri: 'https://device.sso.eu-west-1.amazonaws.com/',
          verificationUriComplete: 'https://device.sso.eu-west-1.amazonaws.com/?user_code=ABCD-EFGH',
          expiresIn: 600,
          interval: 1
        });
      }
      if (url.pathname === '/token') {
        const body: unknown = await request.json();
        const presented = valueAt(body, 'refreshToken');
        if (valueAt(body, 'grantType') === 'refresh_token') {
          if (typeof presented !== 'string' || !fake.validRefreshTokens.has(presented)) {
            return error('InvalidGrantException');
          }
        } else if (approval === 'pending') return error('AuthorizationPendingException');
        else if (approval === 'denied') return error('AccessDeniedException');
        else if (approval === 'expired') return error('ExpiredTokenException');
        issued += 1;
        const refreshToken = `fake-refresh-token-${issued}`;
        fake.validRefreshTokens.add(refreshToken);
        return json({
          accessToken: `fake-access-token-${issued}`,
          tokenType: 'Bearer',
          expiresIn: fake.tokenLifetimeSeconds,
          refreshToken
        });
      }
      const bearer = request.headers.get('x-amz-sso_bearer_token');
      if (url.pathname === '/assignment/accounts') {
        if (!bearer) return error('UnauthorizedException', 401);
        return json({
          accountList: fake.accounts.map(({ accountId, accountName, emailAddress }) => ({
            accountId,
            accountName,
            emailAddress
          }))
        });
      }
      if (url.pathname === '/federation/credentials') {
        if (!bearer?.startsWith('fake-access-token')) return error('UnauthorizedException', 401);
        return json({
          roleCredentials: {
            accessKeyId: 'ASIAFAKE',
            secretAccessKey: 'fake-role-secret',
            sessionToken: 'fake-session-token',
            expiration: Date.now() + 3_600_000
          }
        });
      }
      if (url.pathname === '/assignment/roles') {
        if (!bearer) return error('UnauthorizedException', 401);
        const account = fake.accounts.find(({ accountId }) => accountId === url.searchParams.get('account_id'));
        return json({
          roleList: (account?.roles ?? []).map((roleName) => ({ roleName, accountId: account?.accountId }))
        });
      }
      return new Response('not found', { status: 404 });
    }
  });
  fake.url = `http://127.0.0.1:${server.port}`;
  fake.stop = () => server.stop(true);
  return fake;
};
