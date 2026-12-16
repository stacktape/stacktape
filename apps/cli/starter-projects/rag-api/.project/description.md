- API that answers questions from your own documents and names the documents it used (retrieval-augmented generation).
- Finds the matching passages with [pgvector](https://github.com/pgvector/pgvector) in a
  [Postgres database](https://docs.stacktape.com/resources/databases/relational-database/). Embeddings and answers come from
  [Amazon Bedrock](https://aws.amazon.com/bedrock/), without an API key.
- Runs in [Lambda functions](https://docs.stacktape.com/resources/compute/lambda-function/) behind an [HTTP API Gateway](https://docs.stacktape.com/resources/networking/http-api-gateway/).
