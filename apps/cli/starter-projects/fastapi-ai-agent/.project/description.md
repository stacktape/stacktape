- AI agent in Python with [FastAPI](https://fastapi.tiangolo.com/) and [Pydantic AI](https://ai.pydantic.dev/). It calls your
  Python functions as tools and remembers the conversation.
- Uses a model in [Amazon Bedrock](https://aws.amazon.com/bedrock/), for example Claude. The container signs in with its IAM role, so there is no API key.
- Runs as a [web service](https://docs.stacktape.com/resources/compute/web-service/) and keeps conversations in [DynamoDB](https://docs.stacktape.com/resources/databases/dynamodb/).
