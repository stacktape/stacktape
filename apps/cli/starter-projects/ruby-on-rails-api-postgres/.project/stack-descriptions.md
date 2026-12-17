### 1.1 Web

A [web service](https://docs.stacktape.com/resources/compute/web-service/) built from the `Dockerfile`. `releaseCommand` runs `bin/rails db:migrate` in the
new image before any request gets to it.

### 1.2 Database

A [Postgres database](https://docs.stacktape.com/resources/databases/relational-database/). Rails reads its address from `DATABASE_URL`.
