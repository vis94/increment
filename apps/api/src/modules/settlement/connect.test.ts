import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations } from '../../db/schema/identity';
import { getConnectStatus } from '../identity/org.service';
import { ConnectService } from './connect.service';
import { FakeSettlementProvider } from './fake-settlement.provider';
import type { SettlementEvent } from './settlement-provider';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];

async function makeOrg(db: Db, slug = 'acme') {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug }).returning({ id: organizations.id });
  return org.id;
}

function accountUpdatedEvent(accountId: string, opts: { charges: boolean; payouts: boolean; details: boolean }, id = 'evt_acct_1'): SettlementEvent {
  return {
    id,
    type: 'account_updated',
    rawType: 'account.updated',
    account: {
      id: accountId,
      chargesEnabled: opts.charges,
      payoutsEnabled: opts.payouts,
      detailsSubmitted: opts.details,
    },
  };
}

test('startOnboarding creates + persists a connected account, then reuses it (idempotent)', async () => {
  const { db } = await createTestDb();
  const svc = new ConnectService(db, new FakeSettlementProvider());
  const orgId = await makeOrg(db);

  const first = await svc.startOnboarding(orgId, { returnUrl: 'https://app/r', refreshUrl: 'https://app/x' });
  assert.match(first.url, /^https?:\/\//, 'returns a hosted onboarding URL');

  const after = await getConnectStatus(db, orgId);
  assert.equal(after?.stripeAccountId, `acct_fake_${orgId}`, 'account id persisted on the org');
  assert.equal(after?.chargesEnabled, false, 'not sellable until Stripe clears the account');

  // A second call must not mint a new account — the id is stable.
  await svc.startOnboarding(orgId, { returnUrl: 'https://app/r', refreshUrl: 'https://app/x' });
  assert.equal((await getConnectStatus(db, orgId))?.stripeAccountId, `acct_fake_${orgId}`);
});

test('account.updated webhook flips charges_enabled on the matching org; dedup makes it exactly-once', async () => {
  const { db } = await createTestDb();
  const svc = new ConnectService(db, new FakeSettlementProvider());
  const orgId = await makeOrg(db);
  await svc.startOnboarding(orgId, { returnUrl: 'https://app/r', refreshUrl: 'https://app/x' });
  const accountId = `acct_fake_${orgId}`;

  const evt = accountUpdatedEvent(accountId, { charges: true, payouts: true, details: true });
  assert.deepEqual(await svc.handleOpsEvent(evt), { status: 'applied' });

  const status = await getConnectStatus(db, orgId);
  assert.equal(status?.chargesEnabled, true);
  assert.equal(status?.payoutsEnabled, true);
  assert.equal(status?.connectDetailsSubmitted, true);

  // Same event id replayed → duplicate, no re-apply (F6).
  assert.deepEqual(await svc.handleOpsEvent(evt), { status: 'duplicate' });
});

test('account.updated only affects the org owning that connected account', async () => {
  const { db } = await createTestDb();
  const svc = new ConnectService(db, new FakeSettlementProvider());
  const orgA = await makeOrg(db, 'a');
  const orgB = await makeOrg(db, 'b');
  await svc.startOnboarding(orgA, { returnUrl: 'https://app/r', refreshUrl: 'https://app/x' });
  await svc.startOnboarding(orgB, { returnUrl: 'https://app/r', refreshUrl: 'https://app/x' });

  await svc.handleOpsEvent(accountUpdatedEvent(`acct_fake_${orgA}`, { charges: true, payouts: true, details: true }));

  assert.equal((await getConnectStatus(db, orgA))?.chargesEnabled, true);
  assert.equal((await getConnectStatus(db, orgB))?.chargesEnabled, false, 'org B untouched');
});

test('refreshStatus reports needsOnboarding until an account exists, then syncs from the provider', async () => {
  const { db } = await createTestDb();
  // Fake getAccountStatus reports fully enabled — simulates a cleared account on return.
  const svc = new ConnectService(db, new FakeSettlementProvider());
  const orgId = await makeOrg(db);

  const before = await svc.refreshStatus(orgId);
  assert.equal(before.needsOnboarding, true, 'no account yet');
  assert.equal(before.chargesEnabled, false);

  await svc.startOnboarding(orgId, { returnUrl: 'https://app/r', refreshUrl: 'https://app/x' });
  const after = await svc.refreshStatus(orgId);
  assert.equal(after.chargesEnabled, true, 'synced from provider getAccountStatus');
  assert.equal(after.needsOnboarding, false);
  // Persisted, not just returned.
  assert.equal((await getConnectStatus(db, orgId))?.chargesEnabled, true);
});

test('account.updated webhook normalization (Fake provider verifyWebhook)', async () => {
  const provider = new FakeSettlementProvider();
  const body = JSON.stringify({
    id: 'evt_1',
    type: 'account.updated',
    data: { object: { id: 'acct_x', charges_enabled: true, payouts_enabled: false, details_submitted: true } },
  });
  const evt = provider.verifyWebhook(body, undefined);
  assert.equal(evt.type, 'account_updated');
  assert.deepEqual(evt.account, { id: 'acct_x', chargesEnabled: true, payoutsEnabled: false, detailsSubmitted: true });
});
