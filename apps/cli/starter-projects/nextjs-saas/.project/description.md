- SaaS base in [Next.js](https://nextjs.org/): sign-up, sign-in and a dashboard where every user sees only their own data.
- Accounts are in your own Postgres through [Better Auth](https://www.better-auth.com/), so there is no separate auth service to
  pay for. [Prisma](https://www.prisma.io/) reads and changes the data.
- Runs serverlessly as a [Next.js web resource](https://docs.stacktape.com/resources/frontend/nextjs/) with a
  [Postgres database](https://docs.stacktape.com/resources/databases/relational-database/).
