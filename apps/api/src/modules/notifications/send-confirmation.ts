import QRCode from 'qrcode';
import { and, eq, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { orders } from '../../db/schema/ordering';
import { events, ticketTypes } from '../../db/schema/catalog';
import { users } from '../../db/schema/identity';
import * as Sentry from '@sentry/node';
import { tickets } from '../../db/schema/fulfillment';
import { notifications, emailSuppressions } from '../../db/schema/notifications';
import {
  confirmationHtml,
  confirmationSubject,
  confirmationText,
  type ConfirmationEmailModel,
} from './email-templates';
import type { MailAttachment, MailProvider } from './mail-provider';

type AnyDb = PgDatabase<any, any, any>;

const KIND = 'order_confirmation';

// ─── send-confirmation worker (HR-6) ──────────────────────────────────────────
// Emails the buyer their order receipt + ticket QR codes. Chained by issue-tickets AFTER the
// tickets are committed, so the QRs always exist. Idempotent on (order, kind): the unique
// index means a retried job never double-emails. The mail send is a network call done OUTSIDE
// any DB transaction (HR-4). Delivery state is recorded in the notifications log for support.
export async function sendOrderConfirmation(
  db: AnyDb,
  mail: MailProvider,
  params: { orderId: string },
): Promise<{ sent: boolean; skipped?: string }> {
  const { orderId } = params;

  const [order] = await db
    .select({
      id: orders.id,
      status: orders.status,
      currency: orders.currency,
      subtotalCents: orders.subtotalCents,
      discountCents: orders.discountCents,
      taxCents: orders.taxCents,
      feeCents: orders.feeCents,
      amountCents: orders.amountCents,
      buyerId: orders.buyerId,
      buyerEmail: users.email,
      eventTitle: events.title,
    })
    .from(orders)
    .innerJoin(users, eq(users.id, orders.buyerId))
    .innerJoin(events, eq(events.id, orders.eventId))
    .where(eq(orders.id, orderId));

  if (!order) throw new Error(`send-confirmation: order ${orderId} not found`);
  if (order.status !== 'PAID') return { sent: false, skipped: 'order not paid' };

  const ticketRows = await db
    .select({ id: tickets.id, token: tickets.token, typeName: ticketTypes.name })
    .from(tickets)
    .innerJoin(ticketTypes, eq(ticketTypes.id, tickets.ticketTypeId))
    .where(eq(tickets.orderId, orderId))
    .orderBy(tickets.seq);

  // Chained after issuance, so this should never be empty; throw (not silently send a
  // ticketless email) so a stray early run retries instead.
  if (ticketRows.length === 0) throw new Error(`send-confirmation: no tickets yet for order ${orderId}`);

  // Idempotency claim — own the (order, kind) row before sending. A second job either inserts
  // nothing (conflict) and finds the row already SENT, or re-drives a previously-FAILED send.
  const claimed = await db
    .insert(notifications)
    .values({ channel: 'EMAIL', kind: KIND, toAddress: order.buyerEmail, userId: order.buyerId, orderId, status: 'QUEUED' })
    .onConflictDoNothing({ target: [notifications.orderId, notifications.kind] })
    .returning({ id: notifications.id });

  let notificationId: string;
  if (claimed.length > 0) {
    notificationId = claimed[0].id;
  } else {
    const [existing] = await db
      .select({ id: notifications.id, status: notifications.status })
      .from(notifications)
      .where(and(eq(notifications.orderId, orderId), eq(notifications.kind, KIND)));
    if (existing.status === 'SENT' || existing.status === 'DELIVERED') return { sent: false, skipped: 'already sent' };
    notificationId = existing.id;
  }

  // Deliverability guard: never (re)send to an address that hard-bounced or complained — it wrecks
  // sender reputation and would jeopardize EVERY buyer's tickets. A paid buyer here is flagged for
  // support; they can still self-serve at /account/tickets.
  const [suppressed] = await db
    .select({ reason: emailSuppressions.reason })
    .from(emailSuppressions)
    .where(eq(emailSuppressions.email, order.buyerEmail.toLowerCase()));
  if (suppressed) {
    await db
      .update(notifications)
      .set({ status: 'FAILED', error: `recipient suppressed: ${suppressed.reason}` })
      .where(eq(notifications.id, notificationId));
    Sentry.captureMessage(
      `Order confirmation NOT sent — ${order.buyerEmail} is suppressed (${suppressed.reason}); buyer must self-serve tickets`,
      'warning',
    );
    return { sent: false, skipped: 'recipient suppressed' };
  }

  // Render one QR PNG attachment per ticket.
  const attachments: MailAttachment[] = [];
  const modelTickets: ConfirmationEmailModel['tickets'] = [];
  for (let i = 0; i < ticketRows.length; i++) {
    const t = ticketRows[i];
    const filename = `ticket-${i + 1}.png`;
    if (t.token) {
      const png = await QRCode.toBuffer(t.token, { type: 'png', width: 320, margin: 1 });
      attachments.push({ filename, content: png, contentType: 'image/png' });
    }
    modelTickets.push({ id: t.id, ticketTypeName: t.typeName, attachmentFilename: filename });
  }

  const model: ConfirmationEmailModel = {
    eventTitle: order.eventTitle,
    orderId,
    currency: order.currency,
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    taxCents: order.taxCents,
    feeCents: order.feeCents,
    amountCents: order.amountCents,
    tickets: modelTickets,
  };

  try {
    const res = await mail.send({
      to: order.buyerEmail,
      subject: confirmationSubject(model),
      html: confirmationHtml(model),
      text: confirmationText(model),
      attachments,
      kind: KIND,
    });
    await db
      .update(notifications)
      .set({ status: 'SENT', providerMessageId: res.providerMessageId, sentAt: sql`now()` })
      .where(eq(notifications.id, notificationId));
    return { sent: true };
  } catch (e) {
    await db
      .update(notifications)
      .set({ status: 'FAILED', error: (e as Error).message })
      .where(eq(notifications.id, notificationId));
    throw e;
  }
}
