import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createBoss, PgBossQueue } from './shared/queue/pg-boss.queue';
import { JOB } from './shared/queue/queue';
import { drainOutbox } from './shared/queue/outbox';
import { createDb } from './db/client';
import { releaseExpiredHolds, releaseAbandonedReservations } from './modules/ordering/inventory';
import { createTicketSigner } from './modules/fulfillment/create-ticket-signer';
import { issueTicketsForOrder } from './modules/fulfillment/issue-tickets';
import { createMailProvider } from './modules/notifications/create-mail-provider';
import { sendOrderConfirmation } from './modules/notifications/send-confirmation';

const OUTBOX_POLL_MS = 1000; // how often the relay drains committed outbox rows into the queue

// Background worker process (separate from the API). Hosts pg-boss job handlers:
// the hold sweeper (§7.5) now, plus fulfillment + notifications as they land (Phase 4).
async function main() {
  const log = new Logger('Worker');
  const db = createDb();
  const boss = await createBoss();

  boss.on('error', (err) => log.error('pg-boss error', err as Error));
  await boss.start();

  // pg-boss v10 requires each queue to exist before work/schedule/send (older versions
  // auto-created them; the schedule table has an FK to queue(name)). createQueue is
  // idempotent, so this is safe on every boot.
  for (const name of Object.values(JOB)) {
    await boss.createQueue(name);
  }

  // §7.5 — release expired (still-ACTIVE) holds back to AVAILABLE, every minute.
  await boss.work(JOB.SWEEP_HOLDS, async () => {
    const { released } = await releaseExpiredHolds(db);
    if (released > 0) log.log(`Released ${released} expired hold(s)`);
  });
  await boss.schedule(JOB.SWEEP_HOLDS, '* * * * *');

  // §6 — reclaim RESERVED holds whose payment window lapsed without the order being PAID
  // (abandoned / failed checkout), returning inventory to AVAILABLE. Every minute.
  await boss.work(JOB.SWEEP_RESERVATIONS, async () => {
    const { released } = await releaseAbandonedReservations(db);
    if (released > 0) log.log(`Reclaimed ${released} abandoned reservation(s)`);
  });
  await boss.schedule(JOB.SWEEP_RESERVATIONS, '* * * * *');

  // HR-6 relay — drain the transactional outbox into the queue. Domain transactions enqueue
  // by inserting outbox rows in-tx; this moves committed rows to pg-boss at-least-once.
  const queue = new PgBossQueue(boss);
  let draining = false;
  const relay = setInterval(() => {
    if (draining) return; // never overlap a slow drain with the next tick
    draining = true;
    drainOutbox(db, queue)
      .then(({ sent }) => {
        if (sent > 0) log.log(`Relayed ${sent} outbox job(s)`);
      })
      .catch((err) => log.error('outbox relay error', err as Error))
      .finally(() => {
        draining = false;
      });
  }, OUTBOX_POLL_MS);
  relay.unref(); // don't keep the process alive on this timer alone

  // F11 — issue signed-QR tickets for a PAID order. Idempotent (unique order_item+seq index),
  // so pg-boss at-least-once delivery + outbox retries never double-issue. GCP KMS in prod,
  // LocalDevSigner otherwise (createTicketSigner).
  const signer = createTicketSigner();
  await boss.work(JOB.ISSUE_TICKETS, async (jobs) => {
    for (const job of jobs) {
      const { orderId } = job.data as { orderId: string };
      const { issued } = await issueTicketsForOrder(db, signer, { orderId });
      if (issued > 0) log.log(`Issued ${issued} ticket(s) for order ${orderId}`);
    }
  });

  // Emails the buyer their receipt + ticket QR codes. Chained by issue-tickets (so the QRs
  // exist), idempotent on (order, kind). Resend in prod, console logger otherwise.
  const mail = createMailProvider();
  await boss.work(JOB.SEND_CONFIRMATION, async (jobs) => {
    for (const job of jobs) {
      const { orderId } = job.data as { orderId: string };
      const { sent } = await sendOrderConfirmation(db, mail, { orderId });
      if (sent) log.log(`Sent order confirmation for ${orderId}`);
    }
  });

  log.log('Worker started');

  const shutdown = async () => {
    log.log('Worker shutting down');
    clearInterval(relay);
    await boss.stop();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

void main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
