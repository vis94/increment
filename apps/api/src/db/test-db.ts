import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from './schema/index.js';

// An in-process Postgres (WASM) with the real migrations applied. Used by tests so the
// full schema — enums, FKs, and the no-oversell CHECK constraint — is exercised exactly
// as in production, with no database server to install or manage.
export async function createTestDb() {
  const client = new PGlite(); // ephemeral, in-memory
  const db = drizzle(client, { schema });
  const migrationsFolder = fileURLToPath(new URL('./migrations', import.meta.url));
  await migrate(db, { migrationsFolder });
  return { db, client };
}
