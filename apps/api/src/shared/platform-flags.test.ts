import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../db/test-db';
import { isMaintenanceMode, getMaintenanceState, setMaintenanceMode } from './platform-flags';

test('maintenance mode is off by default', async () => {
  const { db } = await createTestDb();
  assert.equal(await isMaintenanceMode(db), false);
  assert.equal((await getMaintenanceState(db)).enabled, false);
});

test('setMaintenanceMode toggles on (with a note) then off — upsert is idempotent', async () => {
  const { db } = await createTestDb();

  const on = await setMaintenanceMode(db, { enabled: true, note: 'incident-42' });
  assert.equal(on.enabled, true);
  assert.equal(on.note, 'incident-42');
  assert.equal(await isMaintenanceMode(db), true);

  // Re-toggle (same key) updates in place, not a second row.
  const off = await setMaintenanceMode(db, { enabled: false, note: null });
  assert.equal(off.enabled, false);
  assert.equal(await isMaintenanceMode(db), false);
});
