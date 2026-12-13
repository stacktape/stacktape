# User Authentication Pool

A Stacktape user authentication pool wraps Amazon Cognito to handle user sign-up, sign-in, token issuance, and access control. It supports email and phone verification, MFA, social login, OIDC enterprise SSO, and OAuth 2.0 flows.

[Amazon Cognito pricing](https://aws.amazon.com/cognito/pricing/) groups direct and social sign-ins together. SAML and OIDC federation have separate monthly active user rates.

## When to use

Use a user authentication pool when your app needs managed user accounts, password resets, verification, or MFA:

- **Web or mobile apps with user accounts:** Cognito handles sign-up, sign-in, token issuance, and refresh tokens.
- **Social login and SSO:** sign users in with Google, Facebook, Amazon, or an OIDC provider.
- **Protecting API routes:** pair the pool with an [HTTP API Gateway](/resources/networking/http-api-gateway) to validate JWTs before your handler runs.
- **Admin-only account creation:** set `allowOnlyAdminsToCreateAccount: true` to disable public sign-ups for internal tools or invite-only B2B apps.

## When NOT to use

- **Machine-to-machine auth only:** API keys or IAM credentials are simpler; Cognito is built for human sign-in flows.
- **Existing third-party identity provider:** if you already use Auth0, Clerk, Supabase Auth, or Firebase Auth and are happy with it, migrating only helps if you want to consolidate on AWS.
- **Fine-grained authorization:** Cognito proves who a user is, but complex permission checks belong in your application code or a policy engine.
- **No user-facing sign-in:** if only backend services or scheduled jobs call your app, skip the user pool.

## Basic example

All `UserAuthPool` properties are optional. Stacktape creates the Cognito user pool, an app client, a Hosted UI domain, and an SNS IAM role for SMS delivery. Most apps set `userVerificationType` explicitly to control how new users verify their email or phone.


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code'
  });

  return {
    resources: { auth }
  };
});
```


This creates a pool where new users verify their email address with a one-time code. If you omit `userVerificationType`, Stacktape still asks Cognito to verify email addresses. By default, users can sign in with either email or phone number (`allowEmailAsUserName` and `allowPhoneNumberAsUserName` default to `true`), and `unusedAccountValidityDays` defaults to `31`.

### Admin-only accounts

Set `allowOnlyAdminsToCreateAccount: true` to block public sign-ups. Your backend can create accounts through Cognito's `AdminCreateUser` API.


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
    resources: { auth }
  };
});
```


`unusedAccountValidityDays` is Cognito's legacy setting for temporary password validity. Stacktape defaults it to 31 days. For new pools, use `passwordPolicy.temporaryPasswordValidityDays`, which [takes precedence](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_AdminCreateUserConfigType.html).

## Connecting to resources

Add the user pool to a compute resource's [`connectTo`](/configuration/connecting-resources) list to grant `cognito-idp:*` permissions on the pool ARN and inject its connection parameters as environment variables.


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
        httpApiGatewayName: 'gateway',
        method: '*',
        path: '/{proxy+}'
      })
    ]
  });

  return {
    resources: { auth, gateway, api }
  };
});
```


For a resource named `auth`, `connectTo` injects its referenceable parameters as environment variables:

| Variable | Description |
|---|---|
| `STP_AUTH_ID` | Cognito User Pool ID |
| `STP_AUTH_CLIENT_ID` | User Pool Client ID |
| `STP_AUTH_ARN` | User Pool ARN |
| `STP_AUTH_PROVIDER_URL` | Cognito OIDC provider URL |
| `STP_AUTH_DOMAIN` | Hosted UI or custom domain |
| `STP_AUTH_CLIENT_SECRET` | Client secret (injected only when `generateClientSecret: true`) |

For example, use the pool ID for admin operations in `@aws-sdk/client-cognito-identity-provider`. To read the Hosted UI domain in your config, use `$ResourceParam('auth', 'domain')`. Keep client secrets on the server.

## Protecting API routes

Pair a user pool with an [HTTP API Gateway](/resources/networking/http-api-gateway) `cognito` authorizer to validate JWTs before your handler runs. Unauthorized requests receive a `401` automatically.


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
        httpApiGatewayName: 'gateway',
        method: 'GET',
        path: '/me',
        authorizer: {
          type: 'cognito',
          properties: {
            userPoolName: 'auth'
          }
        }
      })
    ]
  });

  return {
    resources: { auth, gateway, api }
  };
});
```


Stacktape uses `userPoolName` to set the JWT audience to the pool's app client ID and the issuer URL from the pool and AWS region. By default, API Gateway reads the token from the `Authorization` header. To use a different header, set `identitySources` on the authorizer, for example `['$request.header.X-Token']`.

For authorization logic beyond JWT checks (such as API keys, database permission lookups, or another identity provider), use a `lambda` authorizer. See [HTTP triggers](/resources/triggers/http-triggers) for all authorizer types.

## Verification

Set `userVerificationType` to choose how new users confirm their email address or phone number:

| Strategy | Behavior |
|---|---|
| `email-code` | Cognito emails a short numeric code the user enters during sign-up |
| `email-link` | Cognito emails a clickable verification link |
| `sms` | Cognito sends a verification code via SMS to the user's phone number |
| `none` | No email or phone verification is required during sign-up |

`email-code` works without extra setup. `email-link` lets users click instead of copying a code. Use `sms` when phone numbers are the primary identifier, and `none` only for trusted internal tools.

Set `emailConfiguration.sesAddressArn` to a verified SES identity before customizing verification messages. The CLI currently requires it for any `userVerificationMessageConfig` override, including `smsMessage`. Without SES, Cognito's built-in email sender has lower daily sending limits.


> **Warning:** `requireEmailVerification` and `requirePhoneNumberVerification` are reserved for forward compatibility and do not change verification behavior. Set `userVerificationType` instead.


## Identity providers

External identity providers let users sign in with existing accounts instead of creating new credentials:

| Provider type | Use case |
|---|---|
| `Google` | Consumer and business apps |
| `Facebook` | Consumer apps |
| `SignInWithApple` | The config type accepts this value, but the CLI cannot generate the provider yet. |
| `LoginWithAmazon` | E-commerce or Alexa-integrated apps |
| `OIDC` | Any OpenID Connect provider (Okta, Azure AD, etc.) |
| `SAML` | The config type accepts this value, but the CLI cannot generate the provider yet. |

Get `clientId` and `clientSecret` from your provider's developer console. Both are required for each `identityProviders` entry. Pass additional provider-specific Cognito settings through `providerDetails`. Store secrets with [`$Secret`](/configuration/directives) rather than committing them (see [secrets](/configuration/secrets) or [`stacktape secret set`](/cli/secret-set)).


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    enableHostedUi: true,
    hostedUiDomainPrefix: 'myapp-login',
    identityProviders: [
      {
        type: 'Google',
        clientId: "$Secret('google-credentials', 'clientId')",
        clientSecret: "$Secret('google-credentials', 'clientSecret')"
      }
    ],
    callbackURLs: ['https://myapp.com/auth/callback'],
    logoutURLs: ['https://myapp.com/logged-out']
  });

  return {
    resources: { auth }
  };
});
```


For each supported provider, Stacktape creates an `AWS::Cognito::UserPoolIdentityProvider` resource and registers it in the client's `SupportedIdentityProviders`. Unless you set `attributeMapping`, Stacktape maps `email` to Cognito's `email` attribute.

For `Google`, `Facebook`, `LoginWithAmazon`, and `OIDC`, Stacktape sets default scopes when `authorizeScopes` is omitted. Set `authorizeScopes` explicitly when you need extra scopes (for example, Google Calendar access).

After adding an external provider, set `allowOnlyExternalIdentityProviders: true` to hide native Cognito sign-in on the Hosted UI. This removes `COGNITO` from `SupportedIdentityProviders`. [Local users can still authenticate through the Cognito API](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_CreateUserPoolClient.html#CognitoUserPools-CreateUserPoolClient-request-SupportedIdentityProviders).

## Lambda hooks

`hooks` attaches [Lambda function](/resources/compute/lambda-function) ARNs to Cognito lifecycle triggers (mapped to `LambdaConfig` on the user pool, with invoke permissions added automatically). Use [`$ResourceParam`](/configuration/referenceable-parameters) to reference a function in the same stack:

| Hook | When it runs | Common use case |
|---|---|---|
| `preSignUp` | Before a new user is created | Validate input, auto-confirm trusted domains, block sign-ups |
| `postConfirmation` | After account confirmation | Create records in your database, provision resources |
| `preAuthentication` | Before credential validation | Block sign-in by IP, device, or user state |
| `postAuthentication` | After successful sign-in | Update last-login timestamps, record analytics |
| `preTokenGeneration` | Before tokens are issued | Add custom claims (roles, permissions) to JWTs |
| `customMessage` | Before sending email/SMS | Customize message content, localize text |
| `userMigration` | When an unknown user signs in | Import users on-the-fly from a legacy system |
| `createAuthChallenge` | During custom auth flow | Generate a custom challenge (e.g., OTP) |
| `defineAuthChallenge` | During custom auth flow | Decide whether a challenge is needed |
| `verifyAuthChallengeResponse` | During custom auth flow | Validate the user's challenge response |

Each hook value must be a Lambda function ARN. Stacktape maps the configured hooks to the Cognito user pool `LambdaConfig`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  UserAuthPool,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const createProfile = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/create-profile.ts'
    })
  });

  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    hooks: {
      postConfirmation: "$ResourceParam('createProfile', 'arn')"
    }
  });

  return {
    resources: { createProfile, auth }
  };
});
```


In this example, `createProfile` runs after each user confirms their account (for example, to write a row to your database), with `$ResourceParam('createProfile', 'arn')` resolved at deploy time.

## Multi-factor authentication

MFA adds a second verification step during sign-in. Stacktape supports three factor types:

| Factor | How it works | Requirements |
|---|---|---|
| `SOFTWARE_TOKEN` | Time-based one-time codes from an authenticator app (Google Authenticator, Authy) | None |
| `SMS` | One-time codes sent via text message | Stacktape creates the SNS IAM role automatically; AWS SNS SMS limits and per-message charges apply |
| `EMAIL_OTP` | One-time codes sent via email | Requires `emailConfiguration.sesAddressArn` with a verified SES identity |

`mfaConfiguration.status` controls enforcement: `ON` requires MFA for all users, `OPTIONAL` lets users opt in, and `OFF` disables it. Starting with `OPTIONAL` lets existing users enroll before you switch to `ON`.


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
    resources: { auth }
  };
});
```


`SOFTWARE_TOKEN` has no per-message cost, works globally, and needs no SES setup. Use `SMS` when users may not have an authenticator app (keeping per-message SNS SMS charges in mind). Use `EMAIL_OTP` if you already have SES configured and want a second factor without a separate app.

## Hosted UI

Stacktape creates a Hosted UI domain for every pool. You can use Cognito's login and registration pages without setting `enableHostedUi`. Set `callbackURLs` and `logoutURLs` explicitly for OAuth redirects.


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
    resources: { auth }
  };
});
```


The `hostedUiDomainPrefix` sets the first part of the Hosted UI URL: `https://<prefix>.auth.<region>.amazoncognito.com`. Choose a prefix that matches your project name. Cognito accepts 1 to 63 lowercase letters, digits and hyphens, starting and ending with a letter or digit, and rejects a prefix that contains `aws`, `amazon` or `cognito`; Stacktape checks this before deploying. Without `hostedUiDomainPrefix`, the prefix is `<stack name>-<pool name>`. When Cognito would reject that, for example for a pool named `cognitoPool`, a new pool gets the same name without the rejected parts and with a short hash. A deployed pool keeps the prefix it has. Use `hostedUiCSS` to provide custom CSS for the Hosted UI, applied via Cognito's `AWS::Cognito::UserPoolUICustomizationAttachment` resource.

**When to enable the Hosted UI:** ship auth quickly without building custom forms, especially with social login providers where the Hosted UI handles OAuth redirects. **When to skip it:** if you want full control over login UI and form validation, build your own screens and call Cognito through the AWS SDK directly.

### Custom domain

By default, the Hosted UI uses a Cognito subdomain. Set `customDomain` to serve it on your own domain (for example, `auth.example.com`):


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
    resources: { auth }
  };
});
```


**When to use a custom domain:** when users see the auth URL during login redirects and you want your own brand (`auth.yourcompany.com`) instead of an `amazoncognito.com` subdomain. **When the default is fine:** for prototypes, internal tools, or apps using custom UI where users never see the Cognito domain, the default subdomain avoids DNS setup and propagation delays.

Cognito requires an ACM certificate in **us-east-1** for the custom domain. By default, Stacktape looks up the certificate and creates the Route 53 record for a verified domain. To manage both outside Stacktape, set `customDomain.disableDnsRecordCreation: true` and supply `customDomain.customCertificateArn`.

## OAuth

Configure the app client's OAuth flows, scopes, and redirect URLs when using the Hosted UI or external identity providers:

- **`allowedOAuthFlows`:** `code` (Authorization Code), `implicit`, or `client_credentials` (server-to-server). Defaults to `['code', 'implicit']`; for most web apps, restrict this to `['code']`.
- **`allowedOAuthScopes`:** scopes the client can request (defaults to `['email', 'openid', 'profile']`). For external provider scopes such as Google Calendar, set `authorizeScopes` on the provider entry in `identityProviders` instead.
- **`callbackURLs`:** allowed redirect URLs after sign-in (must match your app exactly). Defaults to `['http://localhost:3000/api/auth/callback/cognito']`, so set your production URL explicitly before deploying.
- **`logoutURLs`:** allowed redirect URLs after sign-out (defaults to `[]`).
- **`generateClientSecret`:** set to `true` for server-side apps that can keep a secret safe (defaults to `false`).

For server-rendered apps or backend-mediated OAuth flows, use `code` with `generateClientSecret: true`. For single-page apps calling Cognito directly from the browser, use `code` with PKCE and no client secret.

## Password policy

Use `passwordPolicy` to set `minimumLength`, character requirements (`requireLowercase`, `requireUppercase`, `requireNumbers`, `requireSymbols`), and `temporaryPasswordValidityDays`.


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
    resources: { auth }
  };
});
```


`temporaryPasswordValidityDays` sets how long an admin-created user's temporary password stays valid. It supersedes `unusedAccountValidityDays`.

Stacktape sets no custom defaults for `passwordPolicy` (AWS Cognito's own defaults apply if you omit it), so set these fields explicitly in production.

## Client restrictions

By default, Stacktape enables admin password, custom, user password, SRP, and refresh token flows. Use these settings to restrict sign-in and attribute access for the app client.

| Property | Limits |
|---|---|
| `allowedAuthFlows` | Which sign-in flows the client accepts, for example `ALLOW_USER_SRP_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH` only |
| `readAttributes` | Which user attributes tokens and `GetUser` return through the client |
| `writeAttributes` | Which attributes users can set through the client, for example to keep `custom:role` admin-only |

```typescript
new UserAuthPool({
  allowedAuthFlows: ['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
  readAttributes: ['email', 'name'],
  writeAttributes: ['name']
});
```

## Token lifetimes

Stacktape lets you control how long tokens issued by the user pool remain valid:

| Property | Controls | Allowed values | Default |
|---|---|---|---|
| `accessTokenValiditySeconds` | How long access tokens (used for API authorization) are valid | 300 to 86400 seconds | 3600 (1 hour) |
| `idTokenValiditySeconds` | How long ID tokens (containing user profile claims) are valid | 300 to 86400 seconds | 3600 (1 hour) |
| `refreshTokenValidityDays` | How long refresh tokens can obtain new access/ID tokens | 1 to 3650 days | 30 |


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
    resources: { auth }
  };
});
```


Shorter access token lifetimes reduce the window for token theft at the cost of more frequent refresh calls. Longer refresh token lifetimes keep users signed in longer but extend the window for session hijacking. The defaults, 1 hour for access and ID tokens and 30 days for refresh tokens, are a common starting point.

Before Stacktape v4, Cognito read `accessTokenValiditySeconds` and `idTokenValiditySeconds` in hours, so only values from 1 to 24 deployed. Such a value still means that many hours, and the CLI warns you to write it in seconds instead: `accessTokenValiditySeconds: 1` becomes `accessTokenValiditySeconds: 3600`.

The client's `TokenValidityUnits` are seconds for access and ID tokens and days for refresh tokens. An `overrides` entry that sets `AccessTokenValidity` or `IdTokenValidity` on the client is read in seconds too, so a value written in hours before v4 fails to deploy. Set the unit you mean in the same override; the other units stay as they are:

```yaml
resources:
  auth:
    type: user-auth-pool
    properties:
      userVerificationType: email-code
    overrides:
      AuthUserPoolClient:
        AccessTokenValidity: 2
        TokenValidityUnits:
          AccessToken: hours
```

## Custom attributes

The `schema` property lets you define custom attributes stored on each user record. These are useful for data like `role`, `plan`, `tenantId`, or `companyName` that you want attached to the user profile and optionally included in JWT claims (via the `preTokenGeneration` hook).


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
    resources: { auth }
  };
});
```


Each attribute specifies a `name`, `attributeDataType` (such as `String` or `Number`), and optional constraints (`required`, `mutable`, `stringMinLength`, `stringMaxLength`). Attributes marked `developerOnlyAttribute: true` are only accessible from backend code, not end users.


> **Warning:** Cognito user pool custom attribute schemas are difficult to change after creation. Plan the schema before deploying to production.


## Firewall

Attach a regional [web application firewall](/resources/security/web-application-firewall) to inspect requests to the Hosted UI and Cognito token endpoints by setting `useFirewall` to the name of a `WebAppFirewall` resource in your stack.

Use `scope: 'regional'` for Cognito. The current CLI puts the pool ID in the generated association's `ResourceArn` field. The [override](/configuration/overrides-and-escape-hatches) below supplies the ARN that AWS WAF requires. If you rename `auth`, check the association's logical ID with [`stacktape synth`](/cli/synth).


Example (TypeScript):

```typescript
import { defineConfig, UserAuthPool, WebAppFirewall } from 'stacktape';
export default defineConfig(() => {
  const firewall = new WebAppFirewall({
    scope: 'regional'
  });

  const auth = new UserAuthPool({
    userVerificationType: 'email-code',
    useFirewall: 'firewall',
    overrides: {
      AuthWebAclAssociation: { ResourceArn: "$ResourceParam('auth', 'arn')" }
    }
  });

  return {
    resources: { firewall, auth }
  };
});
```


For public sign-in pages, consider rate limits or IP filtering to reduce credential stuffing. See [AWS WAF pricing](https://aws.amazon.com/waf/pricing/) for costs.

## Email configuration

By default, Cognito sends verification codes, password resets, and invites through its built-in sender, which has low daily limits. For production, or whenever you customize email text in `userVerificationMessageConfig` or `inviteMessageConfig`, set `emailConfiguration.sesAddressArn` to a verified SES identity:

- **`sesAddressArn`:** ARN of a verified SES email or domain. Switches Cognito into `DEVELOPER` email sending mode; required for `EMAIL_OTP` MFA and for custom email templates.
- **`from`:** the "From" address shown to recipients (must be verified in SES).
- **`replyToEmailAddress`:** where replies go (defaults to `from` or the Cognito sender).

Use `inviteMessageConfig` to customize the email and SMS sent when an administrator creates an account, with `{username}` and `{####}` placeholders for the username and temporary password.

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


`connectTo` injects all referenceable parameters (`STP_<RESOURCE_NAME>_ID`, `_CLIENT_ID`, `_ARN`, `_PROVIDER_URL`, `_DOMAIN`, plus `_CLIENT_SECRET` when `generateClientSecret: true`) as environment variables. You can also reference any of them in config with [`$ResourceParam`](/configuration/referenceable-parameters).

## FAQ

### When should I use a user auth pool vs a third-party auth service like Auth0?

Use a user auth pool when you need IAM permissions, API Gateway JWT validation, or Lambda hooks for sign-in. Consider Auth0 or Clerk if you want a provider independent of AWS or prebuilt components for several web frameworks.

### How much does Amazon Cognito cost?

[Amazon Cognito](https://aws.amazon.com/cognito/pricing/) bills by monthly active user. Direct and social sign-ins share a pricing tier. SAML and OIDC federation have separate rates.

### How do I protect API routes with the user pool?

Add a `cognito` authorizer to your [HTTP API Gateway](/resources/networking/http-api-gateway) integration and set `authorizer.properties.userPoolName` to your pool name. API Gateway validates the JWT before your handler runs and returns `401` for unauthorized requests. For auth beyond JWT validation (API keys, database permission lookups), use a `lambda` authorizer. See [HTTP triggers](/resources/triggers/http-triggers) for details.

### Which social and enterprise identity providers are supported?

Use `Google`, `Facebook`, `LoginWithAmazon`, or `OIDC`. The CLI cannot yet generate `SignInWithApple` or `SAML` providers. See [Identity providers](#identity-providers) for credentials and Hosted UI settings.

### Can I migrate users from another auth system?

Yes. Attach a `userMigration` Lambda hook that checks credentials against your legacy system. When a user signs in and does not yet exist in Cognito, the hook validates them against the old store and returns their profile, and Cognito creates the user automatically.

### How do I add custom claims (roles, tenant IDs) to JWT tokens?

Use the `preTokenGeneration` Lambda hook to customize ID token claims. Cognito sends a version 1 event by default. To customize access token claims, configure [event version 2 or 3](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-pre-token-generation.html) through a [CloudFormation override](/configuration/overrides-and-escape-hatches).

### Why does my Hosted UI custom domain fail to deploy?

Cognito serves custom domains through CloudFront, so the ACM certificate must be in **us-east-1**. If you manage both DNS and the certificate outside Stacktape, set `customDomain.disableDnsRecordCreation: true` and provide `customDomain.customCertificateArn`. Otherwise, check that Stacktape has verified the domain.
