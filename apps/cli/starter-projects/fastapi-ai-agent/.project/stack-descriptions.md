### 1.1 Agent

A [web service](https://docs.stacktape.com/resources/compute/web-service/). Stacktape detects the Python project and builds the container image, so the
project needs no Dockerfile. `iamRoleStatements` lets the container call models in Amazon Bedrock.

The default gateway ends a request after 30 seconds. For longer answers or streamed ones, set `loadBalancing` to
`application-load-balancer`. It starts at about $27 a month.

### 1.2 Conversations

A [DynamoDB table](https://docs.stacktape.com/resources/databases/dynamodb/) with one item for each conversation.
