### 1.1 n8n

A [web service](https://docs.stacktape.com/resources/compute/web-service/) that runs the official image without building anything. The `DB_POSTGRESDB_*` variables
point n8n at the database. `N8N_ENCRYPTION_KEY` encrypts the saved credentials, so it has to stay the same.

### 1.2 Database

A [Postgres database](https://docs.stacktape.com/resources/databases/relational-database/) with the workflows, credentials and the history of their runs.
