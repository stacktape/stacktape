- Find the ARN of the agent in the Console or with `stacktape info stack`, then ask it something. A session ID has at least 33
  characters, and the agent remembers everything said under the same one:
  ```bash
  aws bedrock-agentcore invoke-agent-runtime --agent-runtime-arn <AGENT_RUNTIME_ARN> \
    --runtime-session-id my-first-support-session-000000001 --cli-binary-format raw-in-base64-out \
    --payload '{"customerId": "cust-1002", "message": "Why is my account blocked? Please have someone call me."}' answer.json
  cat answer.json
  ```
- The sample customers are in `src/get-customer-profile.ts`. Replace them with your own data.
- The gateway accepts calls from anyone who knows its address. Switch its `authorizer` to `jwt` before you connect real data.
- The model is Amazon Nova 2 Lite, which works in every AWS account. For harder questions, set `AI_MODEL` to
  `global.anthropic.claude-opus-5-5`. Open Claude once in the
  [Bedrock console](https://console.aws.amazon.com/bedrock/home#/model-catalog) first, so that AWS enables it for your account.
