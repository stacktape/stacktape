- Slack bot that answers when someone mentions it. It reads the thread first, so it knows what the question is about.
- Uses a model in [Amazon Bedrock](https://aws.amazon.com/bedrock/) without an API key. The messages stay in your AWS account and Slack.
- One [Lambda function](https://docs.stacktape.com/resources/compute/lambda-function/) checks Slack's signature and puts the message in a
  [queue](https://docs.stacktape.com/resources/messaging/sqs-queue/). Another one writes the answer. It costs nothing while nobody asks.
