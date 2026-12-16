- Reads uploaded invoices (PDF, PNG, JPEG or WebP) with an AI model and returns typed JSON: vendor, dates, total and line items.
- Change one schema in `src/invoice.ts` to read contracts, receipts or CVs instead.
- Files go straight to [S3](https://docs.stacktape.com/resources/storage/s3-bucket/), each upload starts a [Lambda function](https://docs.stacktape.com/resources/compute/lambda-function/),
  and the results are in [DynamoDB](https://docs.stacktape.com/resources/databases/dynamodb/). Uses [Amazon Bedrock](https://aws.amazon.com/bedrock/) without an API key.
