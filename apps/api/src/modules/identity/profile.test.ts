import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { users } from '../../db/schema/identity';
import { getProfile, updateProfile } from './org.service';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

test('profile read/update — name + account-level marketing consent (with timestamp)', async () => {
  const { db } = await createTestDb();
  const [u] = await db
    .insert(users)
    .values({ email: 'attendee@example.com', status: 'REGISTERED', name: 'Old Name' })
    .returning({ id: users.id });

  const before = await getProfile(db, u.id);
  assert.equal(before?.email, 'attendee@example.com');
  assert.equal(before?.marketingConsent, false);

  const updated = await updateProfile(db, u.id, { name: 'New Name', marketingConsent: true });
  assert.equal(updated.name, 'New Name');
  assert.equal(updated.marketingConsent, true);

  // marketingConsentAt is stamped when consent changes (HR-9 / preference-center provenance).
  const [row] = await db.select().from(users).where(eq(users.id, u.id));
  assert.ok(row.marketingConsentAt instanceof Date, 'consent timestamp recorded');

  // A name-only update leaves consent untouched.
  const nameOnly = await updateProfile(db, u.id, { name: 'Third' });
  assert.equal(nameOnly.marketingConsent, true);
});

test('updateProfile throws for an unknown user', async () => {
  const { db } = await createTestDb();
  await assert.rejects(
    () => updateProfile(db, '00000000-0000-0000-0000-000000000000', { name: 'x' }),
    /not found/i,
  );
});
