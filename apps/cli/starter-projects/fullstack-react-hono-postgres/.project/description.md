- Full-stack app in one repository: a React app, a [Hono](https://hono.dev/) API and Postgres. The React app knows the types of
  the API's routes without any code generation.
- The React app is on S3 and the CloudFront CDN ([hosting bucket](https://docs.stacktape.com/resources/frontend/static-hosting/)). The API is an always-on
  [container](https://docs.stacktape.com/resources/compute/web-service/).
- [Drizzle](https://orm.drizzle.team/) reads the [database](https://docs.stacktape.com/resources/databases/relational-database/), and each deploy applies new migrations.
