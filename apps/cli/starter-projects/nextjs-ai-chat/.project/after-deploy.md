- Open the **URL** printed to the terminal and ask: "What is the weather in Prague?"
- Every chat has its own address. Reload it, and the conversation is still there.
- Add your own tools in `src/lib/tools.ts`.
- The model is Amazon Nova 2 Lite, which works in every AWS account. For harder questions, set `AI_MODEL` to
  `global.anthropic.claude-opus-5-5`. Open Claude once in the
  [Bedrock console](https://console.aws.amazon.com/bedrock/home#/model-catalog) first, so that AWS enables it for your account.
- Anyone with the URL can chat, and you pay for the model. Add sign-in before you share it: the `nextjs-saas` starter shows how.
