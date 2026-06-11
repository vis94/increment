import { and, eq, isNull } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { users } from '../../db/schema/identity';
import type { ExternalIdentity } from './identity-provider';
import { normalizeEmail } from './email';

type AnyDb = PgDatabase<any, any, any>;

type UserRow = typeof users.$inferSelect;

/**
 * Resolve a verified external identity to our user (INV-7):
 *  1. existing user with this external_auth_id → return it;
 *  2. else a GUEST with the same normalized email → CLAIM it (link external_auth_id,
 *     mark REGISTERED) — preserving all prior orders/tickets (merge, never duplicate);
 *  3. else create a new REGISTERED user.
 */
export async function resolveUserFromIdentity(
  db: AnyDb,
  identity: ExternalIdentity,
): Promise<UserRow> {
  const email = normalizeEmail(identity.email);

  return db.transaction(async (tx) => {
    const linked = await tx
      .select()
      .from(users)
      .where(eq(users.externalAuthId, identity.externalAuthId))
      .limit(1);
    if (linked.length) return linked[0];

    const guest = await tx
      .select()
      .from(users)
      .where(and(eq(users.email, email), isNull(users.externalAuthId)))
      .limit(1);

    if (guest.length) {
      const [claimed] = await tx
        .update(users)
        .set({
          externalAuthId: identity.externalAuthId,
          status: 'REGISTERED',
          name: identity.name ?? guest[0].name,
        })
        // guard the claim against a concurrent claim of the same guest row
        .where(and(eq(users.id, guest[0].id), isNull(users.externalAuthId)))
        .returning();
      if (claimed) return claimed;

      // Lost the race — the row was claimed concurrently; re-read by external id.
      const after = await tx
        .select()
        .from(users)
        .where(eq(users.externalAuthId, identity.externalAuthId))
        .limit(1);
      if (after.length) return after[0];
    }

    const [created] = await tx
      .insert(users)
      .values({ email, externalAuthId: identity.externalAuthId, status: 'REGISTERED', name: identity.name })
      .returning();
    return created;
  });
}

/**
 * Guest buyer find-or-create by normalized email (§4.2) — used by checkout, no auth.
 * Race-safe via the unique email index (insert-or-ignore, then read).
 */
export async function findOrCreateGuestByEmail(
  db: AnyDb,
  rawEmail: string,
  name?: string,
): Promise<UserRow> {
  const email = normalizeEmail(rawEmail);
  return db.transaction(async (tx) => {
    await tx
      .insert(users)
      .values({ email, status: 'GUEST', name })
      .onConflictDoNothing({ target: users.email });
    const [user] = await tx.select().from(users).where(eq(users.email, email)).limit(1);
    return user;
  });
}
