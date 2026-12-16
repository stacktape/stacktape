- Ask the agent something. It remembers everything said under the same `conversation_id`:
  ```bash
  curl <WEB_SERVICE_URL>/chat -H 'content-type: application/json' \
    -d '{"conversation_id": "1", "message": "What is the weather in Prague?"}'
  ```
- Add your own tools in `app/agent.py`. Interactive API docs are at `<WEB_SERVICE_URL>/docs`.
- The model is Amazon Nova 2 Lite, which works in every AWS account. For harder questions, set `AI_MODEL` to
  `global.anthropic.claude-opus-5-5`. Open Claude once in the
  [Bedrock console](https://console.aws.amazon.com/bedrock/home#/model-catalog) first, so that AWS enables it for your account.
- Anyone with the URL can use the agent. Add sign-in before you share it.
