### 1.1 Agent

A [Lambda function](https://docs.stacktape.com/resources/compute/lambda-function/) with its own URL. `responseStreamEnabled` sends the answer to the
browser while the model writes it. `iamRoleStatements` lets the function call models in Amazon Bedrock, and `connectTo`
gives it access to the table and passes the table's name in `STP_CONVERSATIONS_NAME`.

### 1.2 Conversations

A [DynamoDB table](https://docs.stacktape.com/resources/databases/dynamodb/) with one item for each message. You pay only for the requests and the storage
you use.
