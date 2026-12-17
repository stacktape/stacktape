# User Authentication Pool

A Stacktape `UserAuthPool` creates an Amazon Cognito user pool, app client, Hosted UI domain, and SMS IAM role for sign-up, sign-in, MFA, social login, OIDC SSO, and JWT API protection.

[Amazon Cognito pricing](https://aws.amazon.com/cognito/pricing/) groups direct and social sign-ins together; SAML and OIDC federation have separate monthly active user rates.

The pool signs people in and issues the tokens; the gateway checks them, so your function runs only for signed-in users:


> Picture: The browser signs in to the user pool auth and gets an access token, valid for one hour, and a refresh token, valid for 30 days. It sends the access token with each request. The HTTP API checks it and invokes the function. After an hour the HTTP API answers 401 without running the function, and the browser gets a new access token with the refresh token.


## When to use

- **Web or mobile user accounts:** sign-up, sign-in, password resets, verification, and refresh tokens.
- **Social login and SSO:** Google, Facebook, Amazon, or any OIDC provider.
- **JWT-protected API routes:** pair with an [HTTP API Gateway](/resources/networking/http-api-gateway) `cognito` authorizer to reject unauthenticated requests before your handler runs.
- **Invite-only or internal apps:** set `allowOnlyAdminsToCreateAccount: true` to block public sign-ups.

## When NOT to use

- **Machine-to-machine auth only:** API keys or IAM credentials are simpler.
- **Existing third-party provider:** if Auth0, Clerk, Supabase Auth, or Firebase Auth already works for you, migrate only if you want to consolidate on AWS.
- **Fine-grained permissions:** Cognito handles identity; enforce complex role or resource rules in application code.

## Basic example

All `UserAuthPool` properties are optional. Set `userVerificationType` explicitly to control how new users verify their email or phone.


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code'
  });

  return {
    resources: {
      auth
    }
  };
});
```


Even if you omit `userVerificationType`, Stacktape asks Cognito to verify email addresses. By default, users can sign in with email or phone (`allowEmailAsUserName` and `allowPhoneNumberAsUserName` default to `true`), and `unusedAccountValidityDays` defaults to `31`.

### Admin-only accounts

Set `allowOnlyAdminsToCreateAccount: true` to disable public sign-ups. Create accounts from the Console's **Users** tab (**Invite user**) or via Cognito's `AdminCreateUser` API.


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    allowOnlyAdminsToCreateAccount: true,
    unusedAccountValidityDays: 7
  });

  return {
    resources: {
      auth
    }
  };
});
```


For new pools, prefer `passwordPolicy.temporaryPasswordValidityDays` over the legacy `unusedAccountValidityDays`, since it [takes precedence](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_AdminCreateUserConfigType.html).

## Managing users in the Console

Open the user pool in your stage and switch to the **Users** tab (available to Developers, Admins, and Owners) to manage accounts directly against Cognito:

- Filter by status (`All users`, `Unverified`, `Invited`, `Disabled`) or search by email prefix.
- Click **Invite user** to create an account.
- Open row actions on any user to **Disable** (which also signs them out globally), **Enable**, **Reset password**, edit **Groups**, or **Delete** them.


## Connecting to resources

Add the pool to a compute resource's [`connectTo`](/configuration/connecting-resources) list to grant `cognito-idp:*` permissions on the pool ARN and inject its parameters as environment variables.


Example (TypeScript):

```typescript
import {
  defineConfig,
  UserAuthPool,
  LambdaFunction,
  HttpApiGateway,
  HttpApiIntegration,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code'
  });

  const gateway = new HttpApiGateway({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [auth],
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: gateway,
        method: '*',
        path: '/{proxy+}'
      })
    ]
  });

  return {
    resources: {
      auth,
      gateway,
      api
    }
  };
});
```


For a pool named `auth`, `connectTo` injects:

| Variable | Description |
|---|---|
| `STP_AUTH_ID` | Cognito User Pool ID |
| `STP_AUTH_CLIENT_ID` | User Pool Client ID |
| `STP_AUTH_ARN` | User Pool ARN |
| `STP_AUTH_PROVIDER_URL` | Cognito OIDC provider URL |
| `STP_AUTH_DOMAIN` | Hosted UI or custom domain |
| `STP_AUTH_CLIENT_SECRET` | Client secret (only when `generateClientSecret: true`; keep server-side) |

## Protecting API routes

Attach a `cognito` authorizer to an [HTTP API Gateway](/resources/networking/http-api-gateway) integration to validate JWTs before your handler runs. Unauthorized requests receive `401` automatically.


Example (TypeScript):

```typescript
import {
  defineConfig,
  UserAuthPool,
  LambdaFunction,
  HttpApiGateway,
  HttpApiIntegration,
  JsBundleLambdaPackaging,
  CognitoAuthorizer
} from 'stacktape';

export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code'
  });

  const gateway = new HttpApiGateway({});

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    connectTo: [auth],
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: gateway,
        method: 'GET',
        path: '/me',
        authorizer: new CognitoAuthorizer({
          userPoolName: auth
        })
      })
    ]
  });

  return {
    resources: {
      auth,
      gateway,
      api
    }
  };
});
```


API Gateway reads the token from the `Authorization` header by default; override it with `identitySources` (for example, `['$request.header.X-Token']`). For custom checks like API keys or database lookups, use a `lambda` authorizer (see [HTTP triggers](/resources/triggers/http-triggers)).

## Verification

| `userVerificationType` | Behavior |
|---|---|
| `email-code` | Emails a one-time numeric code during sign-up (no extra setup) |
| `email-link` | Emails a clickable verification link |
| `sms` | Sends a verification code via SMS |
| `none` | Skips verification (use only for trusted internal tools) |

Set `emailConfiguration.sesAddressArn` to a verified SES identity before customizing `userVerificationMessageConfig` (the CLI requires it for any message override, including `smsMessage`).


> **Warning:** `requireEmailVerification` and `requirePhoneNumberVerification` are reserved and have no effect. Always set `userVerificationType`.


## Identity providers

| Provider type | Status / use case |
|---|---|
| `Google` | Consumer and business apps |
| `Facebook` | Consumer apps |
| `LoginWithAmazon` | E-commerce or Alexa-integrated apps |
| `OIDC` | Any OpenID Connect provider (Okta, Azure AD, etc.) |
| `SignInWithApple` | Accepted by config types, not yet generated by the CLI |
| `SAML` | Accepted by config types, not yet generated by the CLI |

Every `identityProviders` entry requires `clientId` and `clientSecret`. Store credentials in **Configuration** → **Secrets** (**New secret**) in the Stacktape Console (or with [`stacktape secret set`](/cli/secret-set)) and reference them with [`$Secret`](/configuration/directives).


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool, $Secret } from 'stacktape';

export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    enableHostedUi: true,
    hostedUiDomainPrefix: 'myapp-login',
    identityProviders: [
      {
        type: 'Google',
        clientId: $Secret('google-credentials', 'clientId'),
        clientSecret: $Secret('google-credentials', 'clientSecret')
      }
    ],
    callbackURLs: ['https://myapp.com/auth/callback'],
    logoutURLs: ['https://myapp.com/logged-out']
  });

  return {
    resources: {
      auth
    }
  };
});
```


- Stacktape maps `email` to Cognito's `email` attribute unless you set `attributeMapping`, and applies default scopes unless you set `authorizeScopes`.
- Pass provider-specific Cognito settings through `providerDetails`.
- Set `allowOnlyExternalIdentityProviders: true` to hide native Cognito sign-in on the Hosted UI ([local users can still authenticate via the Cognito API](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_CreateUserPoolClient.html#CognitoUserPools-CreateUserPoolClient-request-SupportedIdentityProviders)).

## Lambda hooks

`hooks` attaches [Lambda function](/resources/compute/lambda-function) ARNs to Cognito lifecycle triggers and adds invoke permissions automatically. For a function in the same stack, pass its [`arn`](/configuration/referenceable-parameters), as in `postConfirmation: createProfile.arn`.

| Hook | When it runs | Common use case |
|---|---|---|
| `preSignUp` | Before user creation | Validate input, auto-confirm trusted domains, block sign-ups |
| `postConfirmation` | After account confirmation | Create database profile records |
| `preAuthentication` | Before credential check | Block sign-in by IP, device, or user state |
| `postAuthentication` | After successful sign-in | Record last-login timestamps or analytics |
| `preTokenGeneration` | Before issuing tokens | Add custom claims (roles, tenant IDs) to JWTs |
| `customMessage` | Before sending email/SMS | Customize or localize verification messages |
| `userMigration` | When an unknown user signs in | Migrate users on the fly from a legacy system |
| `createAuthChallenge` | During custom auth | Generate a custom challenge (e.g., OTP) |
| `defineAuthChallenge` | During custom auth | Decide whether a challenge is needed |
| `verifyAuthChallengeResponse` | During custom auth | Validate the challenge response |


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool, LambdaFunction, JsBundleLambdaPackaging } from 'stacktape';

export default defineConfig(() => {
  const createProfile = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/create-profile.ts'
    })
  });

  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    hooks: {
      postConfirmation: createProfile.arn
    }
  });

  return {
    resources: {
      createProfile,
      auth
    }
  };
});
```


## Multi-factor authentication

Set `mfaConfiguration.status` to `ON` (required for all users), `OPTIONAL` (users opt in; good for rolling MFA out to existing users), or `OFF`.

| Factor (`enabledTypes`) | How it works | Requirements / cost |
|---|---|---|
| `SOFTWARE_TOKEN` | TOTP codes from an authenticator app | None; no per-message cost |
| `SMS` | Codes sent via text message | Stacktape creates the SNS role; AWS SMS limits and per-message fees apply |
| `EMAIL_OTP` | Codes sent via email | Requires `emailConfiguration.sesAddressArn` with a verified SES identity |


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    mfaConfiguration: {
      status: 'OPTIONAL',
      enabledTypes: ['SOFTWARE_TOKEN']
    }
  });

  return {
    resources: {
      auth
    }
  };
});
```


## Hosted UI

Stacktape creates a Hosted UI domain for every pool, so you can use Cognito's login and registration pages without setting `enableHostedUi`. Set `callbackURLs` and `logoutURLs` explicitly for OAuth redirects.


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    enableHostedUi: true,
    hostedUiDomainPrefix: 'myapp-auth',
    userVerificationType: 'email-code',
    callbackURLs: ['https://myapp.com/auth/callback'],
    logoutURLs: ['https://myapp.com/logged-out'],
    allowedOAuthFlows: ['code'],
    allowedOAuthScopes: ['email', 'openid', 'profile']
  });

  return {
    resources: {
      auth
    }
  };
});
```


- **Domain prefix:** `hostedUiDomainPrefix` sets `https://<prefix>.auth.<region>.amazoncognito.com` (1–63 lowercase letters, digits, or hyphens; cannot contain `aws`, `amazon`, or `cognito`). When omitted, Stacktape uses `<stack name>-<pool name>` and sanitizes rejected words with a short hash for new pools.
- **Custom CSS:** pass `hostedUiCSS` to style the Hosted UI.
- Skip the Hosted UI and call Cognito through the AWS SDK directly if you want full control over login forms.

### Custom domain

Serve the Hosted UI on your own domain (such as `auth.example.com`) by adding the domain under **Configuration** → **Domains** (**Add domain**) in the Stacktape Console, then setting `customDomain`:


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    enableHostedUi: true,
    userVerificationType: 'email-code',
    customDomain: {
      domainName: 'auth.example.com'
    },
    callbackURLs: ['https://example.com/auth/callback'],
    logoutURLs: ['https://example.com/logged-out']
  });

  return {
    resources: {
      auth
    }
  };
});
```


Cognito requires an ACM certificate in **us-east-1**. Stacktape looks up the certificate and creates the Route 53 record for verified domains automatically. To manage DNS and certificates yourself, set `customDomain.disableDnsRecordCreation: true` and `customDomain.customCertificateArn`.

## OAuth

- **`allowedOAuthFlows`:** `code`, `implicit`, or `client_credentials` (defaults to `['code', 'implicit']`; restrict web apps to `['code']`).
- **`allowedOAuthScopes`:** defaults to `['email', 'openid', 'profile']`.
- **`callbackURLs`:** defaults to `['http://localhost:3000/api/auth/callback/cognito']`. Set your production URL before deploying.
- **`logoutURLs`:** defaults to `[]`.
- **`generateClientSecret`:** defaults to `false`. Use `true` for server-side OAuth flows; keep `false` with PKCE for SPAs.

## Password policy

Stacktape applies no custom defaults for `passwordPolicy` (AWS Cognito defaults apply), so configure requirements explicitly in production.


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    passwordPolicy: {
      minimumLength: 12,
      requireNumbers: true,
      requireUppercase: true,
      requireLowercase: true,
      temporaryPasswordValidityDays: 3
    }
  });

  return {
    resources: {
      auth
    }
  };
});
```


## Client restrictions

By default, Stacktape enables admin password, custom, user password, SRP, and refresh token flows. Restrict the app client with:

| Property | Controls |
|---|---|
| `allowedAuthFlows` | Allowed sign-in flows (for example `['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']`) |
| `readAttributes` | Attributes returned in tokens and `GetUser` |
| `writeAttributes` | Attributes users can modify themselves (keep `custom:role` admin-only) |


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';

export default defineConfig(() => {
  const auth = new UserAuthPool({
    allowedAuthFlows: ['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
    readAttributes: ['email', 'name'],
    writeAttributes: ['name']
  });

  return {
    resources: {
      auth
    }
  };
});
```


## Token lifetimes

| Property | Controls | Allowed range | Default |
|---|---|---|---|
| `accessTokenValiditySeconds` | Access token lifetime (API auth) | 300–86400 s | 3600 (1 hour) |
| `idTokenValiditySeconds` | ID token lifetime (profile claims) | 300–86400 s | 3600 (1 hour) |
| `refreshTokenValidityDays` | Refresh token lifetime | 1–3650 days | 30 |


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    accessTokenValiditySeconds: 3600,
    idTokenValiditySeconds: 3600,
    refreshTokenValidityDays: 30
  });

  return {
    resources: {
      auth
    }
  };
});
```


Before v4, Cognito read `accessTokenValiditySeconds` and `idTokenValiditySeconds` in hours (1–24). Values from 1 to 24 still deploy as hours with a CLI warning; switch them to seconds (`1` becomes `3600`). Because v4 sets `TokenValidityUnits` to seconds for access/ID tokens and days for refresh tokens, any `overrides` entry that sets `AccessTokenValidity` or `IdTokenValidity` in hours must also specify its unit:


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';

export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    overrides: {
      AuthUserPoolClient: {
        AccessTokenValidity: 2,
        TokenValidityUnits: {
          AccessToken: 'hours'
        }
      }
    }
  });

  return {
    resources: {
      auth
    }
  };
});
```


## Custom attributes

Define custom user fields (`role`, `tenantId`, `plan`) in `schema`. Set `developerOnlyAttribute: true` for backend-only fields.


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    schema: [
      {
        name: 'role',
        attributeDataType: 'String',
        mutable: true,
        stringMinLength: 1,
        stringMaxLength: 50
      },
      {
        name: 'tenantId',
        attributeDataType: 'String',
        required: true,
        mutable: false,
        stringMinLength: 1,
        stringMaxLength: 128
      },
      {
        name: 'loginCount',
        attributeDataType: 'Number',
        mutable: true
      }
    ]
  });

  return {
    resources: {
      auth
    }
  };
});
```


> **Warning:** Cognito custom attribute schemas cannot easily be changed after creation. Finalize attribute names and types before deploying to production.


## Firewall

Attach a regional [web application firewall](/resources/security/web-application-firewall) with `useFirewall` to rate-limit or filter requests to the Hosted UI and the token endpoints. The firewall needs `scope: 'regional'`.


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool, WebAppFirewall } from 'stacktape';

export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional'
  });

  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    useFirewall: firewall
  });

  return {
    resources: {
      firewall,
      auth
    }
  };
});
```


## Email configuration

Cognito's built-in email sender has low daily limits. For production, or whenever you customize `userVerificationMessageConfig` or `inviteMessageConfig`, configure `emailConfiguration`:

- **`sesAddressArn`:** ARN of a verified SES identity. Switches Cognito to `DEVELOPER` mode; required for `EMAIL_OTP` MFA and custom templates.
- **`from`:** verified SES sender address shown to recipients.
- **`replyToEmailAddress`:** reply-to address.

`inviteMessageConfig` supports `{username}` and `{####}` placeholders for admin-created accounts.

## API Reference


### Definition: `UserAuthPoolProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/user-auth-pool` with definition name `UserAuthPoolProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `accessTokenValiditySeconds` | no | `number` | `3600` |
| `allowEmailAsUserName` | no | `boolean` | `true` |
| `allowOnlyAdminsToCreateAccount` | no | `boolean` | `false` |
| `allowOnlyExternalIdentityProviders` | no | `boolean` | `false` |
| `allowPhoneNumberAsUserName` | no | `boolean` | `true` |
| `allowedAuthFlows` | no | `Array<string: "ALLOW_ADMIN_USER_PASSWORD_AUTH" \| "ALLOW_CUSTOM_AUTH" \| "ALLOW_REFRESH_TOKEN_AUTH" \| "ALLOW_USER_AUTH" \| "ALLOW_USER_PASSWORD_AUTH" \| "ALLOW_USER_SRP_AUTH">` | - |
| `allowedOAuthFlows` | no | `Array<string: "client_credentials" \| "code" \| "implicit">` | - |
| `allowedOAuthScopes` | no | `Array<string>` | - |
| `callbackURLs` | no | `Array<string>` | - |
| `customDomain` | no | `UserPoolCustomDomainConfiguration` | - |
| `emailConfiguration` | no | `EmailConfiguration` | - |
| `enableHostedUi` | no | `boolean` | - |
| `generateClientSecret` | no | `boolean` | `false` |
| `hooks` | no | `UserPoolHooks` | - |
| `hostedUiCSS` | no | `string` | - |
| `hostedUiDomainPrefix` | no | `string` | - |
| `idTokenValiditySeconds` | no | `number` | `3600` |
| `identityProviders` | no | `Array<IdentityProvider>` | - |
| `inviteMessageConfig` | no | `InviteMessageConfig` | - |
| `logoutURLs` | no | `Array<string>` | - |
| `mfaConfiguration` | no | `MfaConfiguration` | - |
| `passwordPolicy` | no | `PasswordPolicy` | - |
| `readAttributes` | no | `Array<string>` | - |
| `refreshTokenValidityDays` | no | `number` | `30` |
| `requireEmailVerification` | no | `boolean` | - |
| `requirePhoneNumberVerification` | no | `boolean` | - |
| `schema` | no | `Array<AttributeSchema>` | - |
| `unusedAccountValidityDays` | no | `number` | `31` |
| `useFirewall` | no | `string` | - |
| `userVerificationMessageConfig` | no | `UserVerificationMessageConfig` | - |
| `userVerificationType` | no | `string: "email-code" \| "email-link" \| "none" \| "sms"` | - |
| `writeAttributes` | no | `Array<string>` | - |


## Referenceable parameters


## Referenceable Parameters: `user-auth-pool`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `id` | Id of the userpool | `$ResourceParam("<<resource-name>>", "id")` |
| `clientId` | Id of the userpool | `$ResourceParam("<<resource-name>>", "clientId")` |
| `domain` | Domain of the userpool | `$ResourceParam("<<resource-name>>", "domain")` |


## FAQ

### When should I use a user auth pool vs Auth0 or Clerk?

Use a user auth pool when you want native AWS IAM integration, API Gateway JWT validation, and Lambda lifecycle hooks in your own AWS account. Use Auth0 or Clerk if you want drop-in UI components across multiple frameworks or a provider outside AWS.

### How much does Amazon Cognito cost?

[Amazon Cognito](https://aws.amazon.com/cognito/pricing/) bills per monthly active user. Direct and social sign-ins share a tier, while SAML and OIDC federation have separate rates.

### Can I migrate users from another auth system?

Yes. Attach a `userMigration` Lambda hook that verifies credentials against your legacy store; on first sign-in, Cognito creates the user from the profile your hook returns.

### How do I add custom claims (roles, tenant IDs) to JWT tokens?

Attach a `preTokenGeneration` Lambda hook to modify ID token claims. To customize access token claims as well, configure [event version 2 or 3](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-pre-token-generation.html) through a [CloudFormation override](/configuration/overrides-and-escape-hatches).
