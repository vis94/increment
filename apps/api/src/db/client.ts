import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

// Production Postgres client (single primary writer — INV-2). Read replicas are wired
// at the connection/runtime layer later; the schema and writes target the primary.
//
// Constructing the Pool does NOT open a connection — that happens lazily on first query.
// So the app can boot without a reachable DB; readiness (/readyz) reflects DB health.
export function createDb(connectionString = process.env.DATABASE_URL) {
  const pool = new Pool(connectionString ? { connectionString } : {});
  return drizzle(pool, { schema });
}

export type Db = ReturnType<typeof createDb>;
