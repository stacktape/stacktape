import { boolean, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// After a change here, run `npm run db:generate`. The next deploy applies the new migration.
export const tasks = pgTable('tasks', {
  id: uuid().primaryKey().defaultRandom(),
  title: text().notNull(),
  isDone: boolean('is_done').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});
