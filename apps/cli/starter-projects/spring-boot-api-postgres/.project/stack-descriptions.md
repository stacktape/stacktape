### 1.1 API

A [web service](https://docs.stacktape.com/resources/compute/web-service/) built from the `Dockerfile`. When the app starts, Flyway applies the new
migrations from `src/main/resources/db/migration`.

### 1.2 Database

A [Postgres database](https://docs.stacktape.com/resources/databases/relational-database/). Spring reads its address from `SPRING_DATASOURCE_URL`.
