- Uptime monitoring service with [scheduled](https://docs.stacktape.com/resources/compute/lambda-function/#schedule)
  health checks.
- A Lambda runs every 5 minutes to check all monitored URLs, recording status, latency, and response codes in
  [DynamoDB](https://docs.stacktape.com/resources/databases/dynamodb/).
- Manage monitors and view check history via the REST API.
