- Add a document:
  ```bash
  curl <API_GATEWAY_URL>/documents -H 'content-type: application/json' \
    -d '{"id": "refunds", "text": "Customers can return a product within 30 days. The refund takes five working days."}'
  ```
- Ask a question:
  ```bash
  curl <API_GATEWAY_URL>/ask -H 'content-type: application/json' -d '{"question": "How long does a refund take?"}'
  ```
- The model is Amazon Nova 2 Lite, which works in every AWS account. For harder questions, set `AI_MODEL` to
  `global.anthropic.claude-opus-5-5`. Open Claude once in the
  [Bedrock console](https://console.aws.amazon.com/bedrock/home#/model-catalog) first, so that AWS enables it for your account.
- Anyone with the URL can add documents and ask questions. Add sign-in before you store real documents.
