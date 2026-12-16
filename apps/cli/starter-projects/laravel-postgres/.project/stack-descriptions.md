### 1.1 Web

A [web service](https://docs.stacktape.com/resources/compute/web-service/) built from the `Dockerfile`. `releaseCommand` runs `php artisan migrate` in the
new image before any visitor gets to it.

### 1.2 Database

A [Postgres database](https://docs.stacktape.com/resources/databases/relational-database/). Laravel also keeps its sessions and cache there.
