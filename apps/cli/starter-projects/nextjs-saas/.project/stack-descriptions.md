### 1.1 Web

A [Next.js web resource](https://docs.stacktape.com/resources/frontend/nextjs/): Lambda functions behind the CloudFront CDN. `connectTo` passes the
database's address in `STP_DATABASE_CONNECTION_STRING`.

### 1.2 Database

A [Postgres database](https://docs.stacktape.com/resources/databases/relational-database/). It holds the accounts, the sessions and your own data.

### 1.3 Scripts

`prisma generate` runs before each deploy. `prisma db push` runs after it and changes the tables to match
`prisma/schema.prisma`. When you have data you cannot lose, switch to
[Prisma migrations](https://www.prisma.io/docs/orm/prisma-migrate).
