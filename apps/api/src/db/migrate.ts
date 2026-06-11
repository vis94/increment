import 'dotenv/config';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

// Production migration runner. Uses the Drizzle runtime migrator (a prod dependency), so
// no dev-only drizzle-kit is needed in the deployed image. Run as a release/pre-deploy
// step. Migrations must follow expand/contract so a rollout never breaks the running app.
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const db = drizzle(pool);
  await migrate(db, { migrationsFolder: join(__dirname, 'migrations') });
  await pool.end();
}

void main()
  .then(() => {
    // eslint-disable-next-line no-console
    console.log('migrations applied');
  })
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  });
