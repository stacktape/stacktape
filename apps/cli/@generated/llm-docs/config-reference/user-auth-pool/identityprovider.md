# IdentityProvider API Reference

Resource type: `user-auth-pool`

## TypeScript definition

```typescript
type IdentityProvider = {
  /** OAuth / OIDC client ID */
  clientId: string;
  /** OAuth / OIDC client secret */
  clientSecret: string;
  /** Provider type */
  type: "Facebook" | "Google" | "LoginWithAmazon" | "OIDC" | "SAML" | "SignInWithApple";
  /** Attribute mapping */
  attributeMapping?: unknown;
  /** Requested scopes */
  authorizeScopes?: Array<string>;
  /** Advanced provider options */
  providerDetails?: unknown;
};
```

## Property: `clientId`

- Required: yes
- Type: `string`

OAuth / OIDC client ID

The client ID (sometimes called app ID) that you obtained from the external provider's console.
Cognito presents this ID when redirecting users to the provider.

## Property: `clientSecret`

- Required: yes
- Type: `string`

OAuth / OIDC client secret

The client secret associated with the `clientId`, used by Cognito when exchanging authorization codes for tokens.
This value should be kept confidential and only configured from secure sources.

## Property: `type`

- Required: yes
- Type: `string: "Facebook" | "Google" | "LoginWithAmazon" | "OIDC" | "SAML" | "SignInWithApple"`

Provider type

The kind of external identity provider you want to integrate:

`Facebook`, `Google`, `LoginWithAmazon`, `SignInWithApple`: social identity providers.
`OIDC`: a generic OpenID Connect provider.
`SAML`: a SAML 2.0 identity provider (often used for enterprise SSO).

## Property: `attributeMapping`

- Required: no
- Type: `unknown`

Attribute mapping

Maps attributes from the external provider (for example `email`, `given_name`) to Cognito user pool attributes.
Keys are Cognito attribute names, values are attribute names from the identity provider.

If not provided, Stacktape defaults to mapping `email -> email`.

## Property: `authorizeScopes`

- Required: no
- Type: `Array<string>`

Requested scopes

Additional OAuth scopes to request from the identity provider (for example `openid`, `email`, `profile`).
These control which pieces of user information and permissions your app receives in the provider's tokens.

If omitted, Stacktape uses a reasonable default per provider (see
[AWS::Cognito::UserPoolIdentityProvider](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cognito-userpoolidentityprovider)).

## Property: `providerDetails`

- Required: no
- Type: `unknown`

Advanced provider options

Low‑level configuration passed directly into Cognito's `ProviderDetails` map.
You can use this to override endpoints or supply provider‑specific keys as documented by AWS,
for example `authorize_url`, `token_url`, `attributes_request_method`, `oidc_issuer`, and others.

In most cases you don't need to set this – Stacktape configures sensible defaults for common providers.
