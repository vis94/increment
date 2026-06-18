import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../../db/test-db';
import { organizations, users } from '../../db/schema/identity';
import { events, ticketTypes, discountCodes, discountCodeTicketTypes } from '../../db/schema/catalog';
import { ticketInventory, orders, discountRedemptions } from '../../db/schema/ordering';
import { OrderingService } from './ordering.service';
import { CatalogService } from '../catalog/catalog.service';
import { MarketingService } from '../marketing/marketing.service';
import { FakeSettlementProvider } from '../settlement/fake-settlement.provider';

type Db = Awaited<ReturnType<typeof createTestDb>>['db'];
const PRICE = 5000; // $50
const US = { country: 'US', state: 'CA', postalCode: '94016' };

// Direct seed (bypasses authoring): org + guest + published event + GA tier with big capacity.
async function seed(db: Db, opts: { taxable?: boolean; capacity?: number } = {}) {
  const [org] = await db.insert(organizations).values({ name: 'Acme', slug: 'acme' }).returning({ id: organizations.id });
  const [user] = await db.insert(users).values({ email: 'b@x.com', status: 'GUEST' }).returning({ id: users.id });
  const [event] = await db
    .insert(events)
    .values({ organizationId: org.id, title: 'Show', slug: 'show', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  const cap = opts.capacity ?? 1000;
  const [tt] = await db
    .insert(ticketTypes)
    .values({
      eventId: event.id,
      organizationId: org.id,
      name: 'GA',
      priceCents: PRICE,
      currency: 'USD',
      quantityTotal: cap,
      taxable: opts.taxable ?? true,
    })
    .returning({ id: ticketTypes.id });
  await db.insert(ticketInventory).values({ ticketTypeId: tt.id, total: cap, sold: 0, held: 0 });
  return { orgId: org.id, userId: user.id, eventId: event.id, ttId: tt.id };
}

async function makeCode(
  db: Db,
  orgId: string,
  v: {
    code: string;
    type: 'PERCENT' | 'FIXED';
    value: number;
    eventId?: string | null;
    maxRedemptions?: number | null;
    perBuyerLimit?: number | null;
    startsAt?: Date | null;
    endsAt?: Date | null;
    status?: 'ACTIVE' | 'DISABLED';
  },
) {
  const [row] = await db
    .insert(discountCodes)
    .values({
      organizationId: orgId,
      code: v.code.toUpperCase(),
      type: v.type,
      value: v.value,
      eventId: v.eventId ?? null,
      maxRedemptions: v.maxRedemptions ?? null,
      perBuyerLimit: v.perBuyerLimit ?? null,
      startsAt: v.startsAt ?? null,
      endsAt: v.endsAt ?? null,
      status: v.status ?? 'ACTIVE',
    })
    .returning({ id: discountCodes.id });
  return row.id;
}

const svc = (db: Db, taxBps = 0) => {
  const catalog = new CatalogService(db);
  return new OrderingService(db, new FakeSettlementProvider(taxBps), catalog, new MarketingService(db, catalog));
};

async function buy(
  s: OrderingService,
  p: { eventId: string; ttId: string; userId: string; qty: number; code?: string; address?: typeof US; key: string },
) {
  const hold = await s.createHold({ eventId: p.eventId, lines: [{ ticketTypeId: p.ttId, qty: p.qty }] });
  return s.createOrder({ holdGroupId: hold.holdGroupId, buyerId: p.userId, idempotencyKey: p.key, code: p.code, address: p.address });
}

async function orderRow(db: Db, id: string) {
  const [o] = await db.select().from(orders).where(eq(orders.id, id));
  return o;
}

test('percent discount applies, fee is on the post-discount base, redemption is recorded', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, ttId, userId } = await seed(db);
  const codeId = await makeCode(db, orgId, { code: 'SAVE10', type: 'PERCENT', value: 1000 }); // 10%
  const s = svc(db);

  const res = await buy(s, { eventId, ttId, userId, qty: 2, code: 'save10', key: 'k1' });
  const o = await orderRow(db, res.orderId);
  // subtotal 10000; discount 10% = 1000; fee 7% of 9000 = 630; tax 0; amount = 9630.
  assert.equal(o.subtotalCents, 10000);
  assert.equal(o.discountCents, 1000);
  assert.equal(o.feeCents, 630);
  assert.equal(o.taxCents, 0);
  assert.equal(o.amountCents, 9630);
  assert.equal(o.discountCodeId, codeId);

  const reds = await db.select().from(discountRedemptions).where(eq(discountRedemptions.discountCodeId, codeId));
  assert.equal(reds.length, 1);
  assert.equal(reds[0].amountCents, 1000);
  const [dc] = await db.select().from(discountCodes).where(eq(discountCodes.id, codeId));
  assert.equal(dc.timesRedeemed, 1, 'redeemed counter incremented atomically');
});

test('fixed discount is capped at the applicable subtotal', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, ttId, userId } = await seed(db);
  await makeCode(db, orgId, { code: 'TWENTY', type: 'FIXED', value: 2000 }); // $20 off
  const s = svc(db);

  const res = await buy(s, { eventId, ttId, userId, qty: 2, code: 'TWENTY', key: 'k1' });
  const o = await orderRow(db, res.orderId);
  // subtotal 10000; discount 2000; fee 7% of 8000 = 560; amount = 8560.
  assert.equal(o.discountCents, 2000);
  assert.equal(o.feeCents, 560);
  assert.equal(o.amountCents, 8560);
});

test('invalid codes are rejected (unknown, expired, disabled, wrong event)', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, ttId, userId } = await seed(db);
  const s = svc(db);
  const past = new Date('2020-01-01T00:00:00Z');

  const [other] = await db
    .insert(events)
    .values({ organizationId: orgId, title: 'Other', slug: 'other', currency: 'USD', status: 'PUBLISHED' })
    .returning({ id: events.id });
  await makeCode(db, orgId, { code: 'OLD', type: 'PERCENT', value: 1000, endsAt: past });
  await makeCode(db, orgId, { code: 'OFF', type: 'PERCENT', value: 1000, status: 'DISABLED' });
  await makeCode(db, orgId, { code: 'OTHEREVENT', type: 'PERCENT', value: 1000, eventId: other.id });

  await assert.rejects(() => buy(s, { eventId, ttId, userId, qty: 1, code: 'NOPE', key: 'k1' }), /unknown discount/i);
  await assert.rejects(() => buy(s, { eventId, ttId, userId, qty: 1, code: 'OLD', key: 'k2' }), /expired/i);
  await assert.rejects(() => buy(s, { eventId, ttId, userId, qty: 1, code: 'OFF', key: 'k3' }), /not active/i);
  await assert.rejects(() => buy(s, { eventId, ttId, userId, qty: 1, code: 'OTHEREVENT', key: 'k4' }), /not valid for this event/i);
});

test('max-redemptions cap is enforced (no over-redemption)', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, ttId, userId } = await seed(db);
  await makeCode(db, orgId, { code: 'ONCE', type: 'PERCENT', value: 1000, maxRedemptions: 1 });
  const s = svc(db);

  await buy(s, { eventId, ttId, userId, qty: 1, code: 'ONCE', key: 'k1' });
  await assert.rejects(() => buy(s, { eventId, ttId, userId, qty: 1, code: 'ONCE', key: 'k2' }), /fully redeemed/i);
});

test('a code scoped to a different tier does not apply to the cart', async () => {
  const { db } = await createTestDb();
  const { orgId, eventId, ttId, userId } = await seed(db);
  // A real VIP tier the code is scoped to, but the cart is GA → not applicable.
  const [vip] = await db
    .insert(ticketTypes)
    .values({ eventId, organizationId: orgId, name: 'VIP', priceCents: 15000, currency: 'USD', quantityTotal: 10 })
    .returning({ id: ticketTypes.id });
  const codeId = await makeCode(db, orgId, { code: 'VIPONLY', type: 'PERCENT', value: 5000 });
  await db.insert(discountCodeTicketTypes).values({ discountCodeId: codeId, ticketTypeId: vip.id });
  const s = svc(db);

  await assert.rejects(() => buy(s, { eventId, ttId, userId, qty: 1, code: 'VIPONLY', key: 'k1' }), /does not apply/i);
});

test('sales tax is computed on the taxable portion (Fake rate + address)', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId, userId } = await seed(db, { taxable: true });
  const s = svc(db, 800); // 8% tax

  const res = await buy(s, { eventId, ttId, userId, qty: 2, address: US, key: 'k1' });
  const o = await orderRow(db, res.orderId);
  // subtotal 10000; tax 8% = 800; fee 7% = 700; amount = 11500.
  assert.equal(o.taxCents, 800);
  assert.equal(o.feeCents, 700);
  assert.equal(o.amountCents, 11500);
});

test('a non-taxable tier collects no tax even with a rate + address', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId, userId } = await seed(db, { taxable: false });
  const s = svc(db, 800);
  const res = await buy(s, { eventId, ttId, userId, qty: 2, address: US, key: 'k1' });
  assert.equal((await orderRow(db, res.orderId)).taxCents, 0);
});

test('no address ⇒ no tax (no nexus), regardless of rate', async () => {
  const { db } = await createTestDb();
  const { eventId, ttId, userId } = await seed(db);
  const s = svc(db, 800);
  const res = await buy(s, { eventId, ttId, userId, qty: 1, key: 'k1' }); // no address
  assert.equal((await orderRow(db, res.orderId)).taxCents, 0);
});

test('breakdown invariant holds across discount × tax × qty combinations (property)', async () => {
  // For every combination, the stored order must satisfy the money identity exactly and stay
  // non-negative — the same identity the DB CHECK enforces, asserted end-to-end through pricing.
  let key = 0;
  for (const qty of [1, 3]) {
    for (const discountBps of [0, 1500, 3333]) {
      for (const taxBps of [0, 875]) {
        const { db } = await createTestDb();
        const { orgId, eventId, ttId, userId } = await seed(db);
        let code: string | undefined;
        if (discountBps > 0) {
          code = `D${discountBps}`;
          await makeCode(db, orgId, { code, type: 'PERCENT', value: discountBps });
        }
        const s = svc(db, taxBps);
        const res = await buy(s, { eventId, ttId, userId, qty, code, address: US, key: `k${key++}` });
        const o = await orderRow(db, res.orderId);

        assert.equal(
          o.amountCents,
          o.subtotalCents - o.discountCents + o.taxCents + o.feeCents,
          `amount must reconcile (qty=${qty} disc=${discountBps} tax=${taxBps})`,
        );
        for (const v of [o.subtotalCents, o.discountCents, o.taxCents, o.feeCents, o.amountCents]) {
          assert.ok(v >= 0, 'no negative money');
        }
        assert.equal(o.subtotalCents, qty * PRICE);
        assert.equal(res.amountCents, o.amountCents, 'returned amount matches stored');
      }
    }
  }
});
