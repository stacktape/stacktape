# @stacktape/pricing

This package owns the pricing catalog ingestion and the Stacktape resource cost estimator used by the public CLI and the
private Console applications.

- `catalog` is the public catalog-download contract, the product-name builders (`pricingProducts`), regional price
  lookup and flat monthly-price calculation.
- `estimator` maps authored Stacktape resources to pricing products and prices them from a price source.
- `source` defines the price source (`getPrices(productNames)`) and its snapshot implementation.
- `snapshot` is the price file format: one gzip-compressed, versioned, validated JSON of every product and region.
- `bundled` is the only price data the CLI and the Console use at runtime: the snapshot in `generated/aws-prices.ts`
  (base64, so every bundler and runtime loads it as code), decoded on first use.
  `pnpm --filter @stacktape/cli run refresh:catalog:aws-prices` rewrites it before each release; never edit it by hand.
  Prices are as old as the build, and the snapshot's `createdAt` is the date both apps show. There is no price table,
  loader or published file.
- `summary` turns an estimate into its four parts (fixed, usage-priced, third-party, not priced), compares two of them
  and formats the pull-request cost line. The CLI and the Console use the same functions.
- `refresh` (`buildPriceSnapshot`) builds and validates the snapshot from AWS's public price files. Only the refresh
  script runs it; a partial refresh throws and writes nothing.
- `internal/products.ts` holds the product names; `internal/pricing.ts` the price-file download, CSV parsing and static
  prices. The CLI and the Console import the estimator, snapshot, source, bundled snapshot and summary: keep the
  price-file download and CSV parsing out of their import graph.
- Price files are parsed as they download and never stored or held whole (EC2's is about 6 GB). The EC2 file's Reserved
  rows, about 70% of it, are removed before CSV parsing because its builder uses only on-demand rows; an offer whose
  builder starts reading other term types must leave `OFFERS_PRICED_ON_DEMAND_ONLY`.
- Keep the historical product names, CSV filtering rules and static prices stable. New products are additive.
- Quoted fields, escaped quotes, blank columns, and multi-name product rows are compatibility fixtures for
  `@fast-csv/parse` v5 and must stay deterministic.
- Unsupported resource types are named with a reason in `unpricedResources`/`unpricedReasons`, independently, so one
  resource the estimator cannot price never discards the estimates of the others.
- Estimator tests use rows copied verbatim from AWS's price files (`src/fixtures/regional`). Compute expected amounts
  from the rates, not from the code.
- Tests must not contact AWS.
- Do not turn this package into a general AWS or utility package.
