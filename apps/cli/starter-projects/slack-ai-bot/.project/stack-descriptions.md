### 1.1 Receive event

Slack calls this function's URL. The function refuses requests that Slack did not sign, queues the message and answers
within the three seconds that Slack allows.

### 1.2 Mentions

An [SQS queue](https://docs.stacktape.com/resources/messaging/sqs-queue/) between the two functions. If an answer fails, the message comes back and is
tried again.

### 1.3 Answer mention

Reads the thread from Slack, asks the model and posts the answer to the thread.
