import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/db/schema.ts',
  dialect: 'postgresql',
  // Encrypts the connection to AWS, and still works with a local database that has no certificate.
  dbCredentials: { url: `${process.env.STP_DATABASE_CONNECTION_STRING}?sslmode=prefer` }
});
