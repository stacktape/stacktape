- Ask for an upload link, then upload an invoice to it:
  ```bash
  curl <API_GATEWAY_URL>/documents -H 'content-type: application/json' -d '{"contentType": "application/pdf"}'
  curl -X PUT '<uploadUrl>' -H 'content-type: application/pdf' --data-binary @invoice.pdf
  ```
- Read the result a few seconds later. `status` changes from `waiting` to `done`:
  ```bash
  curl <API_GATEWAY_URL>/documents/<id>
  ```
- The model is Amazon Nova 2 Lite, which works in every AWS account. For harder questions, set `AI_MODEL` to
  `global.anthropic.claude-opus-5-5`. Open Claude once in the
  [Bedrock console](https://console.aws.amazon.com/bedrock/home#/model-catalog) first, so that AWS enables it for your account.
- Anyone with the URL can upload documents. Add sign-in before you use it for real ones.
