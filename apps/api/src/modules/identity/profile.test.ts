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

test('profile demographics — DOB + gender captured, validated, and round-tripped', async () => {
  const { db } = await createTestDb();
  const [u] = await db
    .insert(users)
    .values({ email: 'demo@example.com', status: 'REGISTERED' })
    .returning({ id: users.id });

  // Not provided at first.
  const before = await getProfile(db, u.id);
  assert.equal(before?.dateOfBirth, null);
  assert.equal(before?.gender, null);

  const updated = await updateProfile(db, u.id, { dateOfBirth: '1996-04-12', gender: 'FEMALE' });
  assert.equal(updated.dateOfBirth, '1996-04-12');
  assert.equal(updated.gender, 'FEMALE');

  // Invalid values are rejected (server-side validation).
  await assert.rejects(() => updateProfile(db, u.id, { gender: 'martian' }), /invalid gender/i);
  await assert.rejects(() => updateProfile(db, u.id, { dateOfBirth: '2099-01-01' }), /future/i);
  await assert.rejects(() => updateProfile(db, u.id, { dateOfBirth: 'not-a-date' }), /YYYY-MM-DD/i);

  // PREFER_NOT_TO_SAY is a real stored value (distinct from null); DOB can be cleared.
  const declined = await updateProfile(db, u.id, { gender: 'PREFER_NOT_TO_SAY', dateOfBirth: null });
  assert.equal(declined.gender, 'PREFER_NOT_TO_SAY');
  assert.equal(declined.dateOfBirth, null);
});

test('updateProfile throws for an unknown user', async () => {
  const { db } = await createTestDb();
  await assert.rejects(
    () => updateProfile(db, '00000000-0000-0000-0000-000000000000', { name: 'x' }),
    /not found/i,
  );
});
