import 'dotenv/config';
import { createDb } from './client';
import { ensureRolesSeeded } from '../modules/identity/seed-roles';

// Seed reference data required for the app to function (RBAC roles + permissions).
// Run after migrations. Idempotent.
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const db = createDb();
  await ensureRolesSeeded(db);
}

void main()
  .then(() => {
    // eslint-disable-next-line no-console
    console.log('seed complete');
    process.exit(0);
  })
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  });
