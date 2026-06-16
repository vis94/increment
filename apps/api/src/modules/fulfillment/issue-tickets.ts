import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { orders, orderItems } from '../../db/schema/ordering';
import { signingKeys, tickets } from '../../db/schema/fulfillment';
import { enqueueInTx } from '../../shared/queue/outbox';
import { JOB } from '../../shared/queue/queue';
import { assembleCompactJws, signingInput, type JwsHeader, type TicketTokenPayload } from './jws';
import type { ActiveSigningKey, TicketSigner } from './ticket-signer';

type AnyDb = PgDatabase<any, any, any>;

// ─── issue-tickets worker (F11, HR-6) ─────────────────────────────────────────
// Turns a PAID order into signed, scannable tickets — one per unit of each order line. Driven
// by the transactional outbox (markOrderPaid enqueues `issue-tickets`), so it is at-least-once
// and MUST be idempotent: a retry re-issues nothing thanks to the unique (order_item, seq)
// index. Attendee defaults to the buyer (NULL attendee_* ⇒ attendee = buyer).
//
// HR-4 ordering: all KMS signing happens BEFORE the DB transaction opens — never a network
// call inside an open Postgres tx. We sign only the tickets that don't already exist, so a
// full retry of a completed order does zero signing.
export async function issueTicketsForOrder(
  db: AnyDb,
  signer: TicketSigner,
  params: { orderId: string },
): Promise<{ issued: number }> {
  const { orderId } = params;

  const [order] = await db
    .select({
      id: orders.id,
      eventId: orders.eventId,
      organizationId: orders.organizationId,
      buyerId: orders.buyerId,
      status: orders.status,
    })
    .from(orders)
    .where(eq(orders.id, orderId));

  if (!order) throw new Error(`issue-tickets: order ${orderId} not found`);
  if (order.status !== 'PAID') {
    // Only paid orders yield tickets. The outbox only enqueues after the PAID write, so this is
    // a defensive guard (e.g. a stale/duplicate job) — a no-op, not an error.
    return { issued: 0 };
  }

  const items = await db
    .select({ id: orderItems.id, ticketTypeId: orderItems.ticketTypeId, qty: orderItems.qty })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));

  // What's already been issued (idempotency pre-check — avoids redundant KMS signs on retry).
  const existing = await db
    .select({ orderItemId: tickets.orderItemId, seq: tickets.seq })
    .from(tickets)
    .where(eq(tickets.orderId, orderId));
  const have = new Set(existing.map((t) => `${t.orderItemId}:${t.seq}`));

  const active = await signer.getActiveKey();
  const issuedAt = Math.floor(Date.now() / 1000);

  const toInsert: (typeof tickets.$inferInsert)[] = [];
  for (const item of items) {
    for (let seq = 1; seq <= item.qty; seq++) {
      if (have.has(`${item.id}:${seq}`)) continue;
      const ticketId = randomUUID();
      const token = await signTicketToken(signer, active, {
        ticket_id: ticketId,
        event_id: order.eventId,
        ticket_type_id: item.ticketTypeId,
        issued_at: issuedAt,
      });
      toInsert.push({
        id: ticketId,
        orderId,
        orderItemId: item.id,
        seq,
        ticketTypeId: item.ticketTypeId,
        eventId: order.eventId,
        organizationId: order.organizationId,
        buyerId: order.buyerId,
        kid: active.kid,
        token,
        status: 'ISSUED',
      });
    }
  }

  if (toInsert.length === 0) return { issued: 0 };

  await db.transaction(async (tx) => {
    // tickets.kid FKs signing_keys — register the active public key (idempotent) before insert.
    await tx
      .insert(signingKeys)
      .values({ kid: active.kid, publicKey: active.publicJwk.x, secretRef: active.secretRef, status: 'ACTIVE' })
      .onConflictDoNothing({ target: signingKeys.kid });
    // onConflictDoNothing on (order_item, seq) makes concurrent/duplicate runs no-ops.
    await tx.insert(tickets).values(toInsert).onConflictDoNothing({ target: [tickets.orderItemId, tickets.seq] });
    // HR-6 — chain the confirmation email transactionally with the ticket rows, so the email
    // worker only ever runs once the tickets it embeds are committed (no sibling-job race).
    await enqueueInTx(tx, JOB.SEND_CONFIRMATION, { orderId });
  });

  return { issued: toInsert.length };
}

// Assemble a compact JWS ticket token: sign base64url(header).base64url(payload) with the
// active key and append the base64url signature.
async function signTicketToken(
  signer: TicketSigner,
  active: ActiveSigningKey,
  payload: TicketTokenPayload,
): Promise<string> {
  const header: JwsHeader = { alg: 'EdDSA', typ: 'JWT', kid: active.kid };
  const input = signingInput(header, payload);
  const sig = await signer.sign(active.kid, input);
  return assembleCompactJws(input, sig);
}
