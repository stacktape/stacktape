### 1.1 Web

A [hosting bucket](https://docs.stacktape.com/resources/frontend/static-hosting/) with the built React app, served by the CloudFront CDN.
`injectEnvironment` gives the app the API's address when it is deployed, so the same build works in every stage.

### 1.2 API

A [web service](https://docs.stacktape.com/resources/compute/web-service/). Stacktape bundles `api/src/index.ts` into a container image, so the project
needs no Dockerfile.

### 1.3 Database

A [Postgres database](https://docs.stacktape.com/resources/databases/relational-database/). `connectTo` passes its address to the API in
`STP_DATABASE_CONNECTION_STRING`.
