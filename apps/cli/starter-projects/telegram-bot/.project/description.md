- [Telegram bot](https://core.telegram.org/bots) running serverlessly in
  [AWS Lambda](https://docs.stacktape.com/resources/compute/lambda-function/) with
  [Lambda URL](https://docs.stacktape.com/resources/compute/lambda-function/#lambda-url).
- Uses Telegram's webhook mode — no polling needed. Lambda is invoked only when messages arrive.
- Pay only for messages your bot processes. Zero cost when idle.
