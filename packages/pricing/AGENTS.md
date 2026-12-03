# @stacktape/pricing

This package owns the pricing catalog ingestion and the Stacktape resource cost estimator used by the public CLI and the
private Console applications.

- `catalog` is the public catalog-download contract, the product-name builders (`pricingProducts`), regional price
  lookup and flat monthly-price calculation.
- `estimator` maps authored Stacktape resources to pricing products and prices them from a price source: a snapshot in
  the CLI, or the Console DynamoDB table (`dynamoDbTableName`, unchanged for the Console's anonymous price API).
- `source` defines the price source (`getPrices(productNames)`) with its snapshot and DynamoDB implementations.
- `snapshot` is the published price file: one gzip-compressed, versioned, validated JSON of every product and region. A
  format change that older CLIs cannot read needs a new `formatVersion` and a new published path.
- `summary` turns an estimate into its four parts (fixed, usage-priced, third-party, not priced), compares two of them
  and formats the pull-request cost line. The CLI and the Console use the same functions.
- `refresh` is the single high-level operation used by the Console price-loader Lambda. It returns the validated
  snapshot the loader publishes. `buildPriceSnapshot` builds the same file from AWS's public price files with no table;
  the CLI's `refresh:catalog:aws-prices` uses it for the bundled copy.
- `internal/products.ts` holds the product names; `internal/pricing.ts` the price-file download, CSV parsing and static
  prices; `internal/dynamodb.ts` the table reads and writes. The CLI imports the estimator, snapshot, source and
  summary: keep the price-file download and CSV parsing out of their import graph.
- The loader runs in a 10 GB, 15-minute Lambda function. Price files are parsed as they download and never stored or
  held whole (EC2's is about 6 GB). The EC2 file's Reserved rows, about 70% of it, are removed before CSV parsing
  because its builder uses only on-demand rows; an offer whose builder starts reading other term types must leave
  `OFFERS_PRICED_ON_DEMAND_ONLY`. Table writes run a few requests at a time and retry throttled items for a bounded
  time, because a complete refresh rewrites about 5,000 items at once.
- Keep the historical product names, CSV filtering rules, static prices, DynamoDB item shape, and 25-item batch size
  stable unless a deliberate data migration is planned. New products are additive.
- The package intentionally standardizes on `@fast-csv/parse` v5, matching the already-deployed Console loader. This
  updates the CLI generator from v4; quoted fields, escaped quotes, blank columns, and multi-name product rows are
  compatibility fixtures and must stay deterministic.
- Unsupported resource types are named with a reason in `unpricedResources`/`unpricedReasons`, independently, so one
  resource the estimator cannot price never discards the estimates of the others.
- Estimator tests use rows copied verbatim from AWS's price files (`src/fixtures/regional`). Compute expected amounts
  from the rates, not from the code.
- Tests must not contact AWS Pricing or DynamoDB.
- Do not turn this package into a general AWS or utility package.
