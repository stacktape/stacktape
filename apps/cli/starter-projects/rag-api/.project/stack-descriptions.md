### 1.1 Database

A [Postgres database](https://docs.stacktape.com/resources/databases/relational-database/). After each deploy, the `setUpDatabase` script turns on the
`vector` extension and creates the table and its index.

### 1.2 Ingest

Handles `POST /documents`. It splits the text into passages, gets an embedding for each one and stores them in one
transaction. Sending a document with the same `id` replaces it.

### 1.3 Ask

Handles `POST /ask`. It finds the five passages closest to the question and gives them to the model. HTTP API Gateway ends
a request after 30 seconds.
