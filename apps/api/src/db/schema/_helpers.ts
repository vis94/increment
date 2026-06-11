import { timestamp } from 'drizzle-orm/pg-core';

// Standard created_at / updated_at columns (timestamptz). Spread into every table.
export const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};
