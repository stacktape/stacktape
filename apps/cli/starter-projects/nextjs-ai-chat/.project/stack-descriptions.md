### 1.1 Web

A [Next.js web resource](https://docs.stacktape.com/resources/frontend/nextjs/): Lambda functions behind the CloudFront CDN. `streamingEnabled` sends an
answer while the model writes it. `iamRoleStatements` lets the app call models in Amazon Bedrock.

### 1.2 Chats

A [DynamoDB table](https://docs.stacktape.com/resources/databases/dynamodb/) with one item for each chat. `connectTo` gives the app access to it.
