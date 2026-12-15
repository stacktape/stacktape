# LambdaAuthorizerProperties API Reference

Resource type: `user-auth-pool`

## TypeScript definition

```typescript
type LambdaAuthorizerProperties = {
  /** Name of the authorizer function */
  functionName: string;
  /** Cache authorizer results */
  cacheResultSeconds?: number;
  /** Use IAM-style (v1) authorizer responses */
  iamResponse?: boolean;
  /** Where to read identity data from */
  identitySources?: Array<string>;
};
```

## Property: `functionName`

- Required: yes
- Type: `string`

Name of the authorizer function

The Stacktape name of a `function` resource that should run for each authorized request.
API Gateway calls this Lambda, passes request details, and uses its response to allow or deny access.

## Property: `cacheResultSeconds`

- Required: no
- Type: `number`

Cache authorizer results

Number of seconds API Gateway should cache the result of the Lambda authorizer for a given identity.
While cached, repeated requests skip calling your authorizer function and reuse the previous result.

This value is applied to `AuthorizerResultTtlInSeconds`. If omitted, Stacktape sets it to `0` (no caching).

## Property: `iamResponse`

- Required: no
- Type: `boolean`

Use IAM-style (v1) authorizer responses

If `true`, your Lambda must return a full IAM policy document (the "v1" format).
If `false` or omitted, Stacktape enables **simple responses** (the HTTP API v2 payload format)
so your Lambda can return a small JSON object with an `isAuthorized` flag and optional context.

This flag is wired to `EnableSimpleResponses` on the underlying `AWS::ApiGatewayV2::Authorizer`.

## Property: `identitySources`

- Required: no
- Type: `Array<string>`

Where to read identity data from

A list of request fields API Gateway should pass into your Lambda authorizer (for example headers, query parameters,
or stage variables) using the `$request.*` syntax.

When left empty, no specific identity sources are configured and your Lambda must inspect the incoming event directly.
