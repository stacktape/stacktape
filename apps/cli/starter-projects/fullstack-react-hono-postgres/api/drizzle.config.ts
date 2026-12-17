import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './api/src/schema.ts',
  out: './api/migrations',
  // Encrypts the connection to AWS, and still works with a local database that has no certificate.
  dbCredentials: { url: `${process.env.STP_DATABASE_CONNECTION_STRING}?sslmode=prefer` }
});
