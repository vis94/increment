import 'dotenv/config';
import './instrument'; // Sentry — load before the queue/db modules so instrumentation can patch them
import * as Sentry from '@sentry/node';
import type PgBoss from 'pg-boss';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { createAppLogger } from './shared/logger';
import { runWithRequestId } from './shared/request-context';
import { runWithJobCorrelation } from './shared/queue/job-context';
import { createBoss, PgBossQueue } from './shared/queue/pg-boss.queue';
import { JOB } from './shared/queue/queue';
import { drainOutbox } from './shared/queue/outbox';
import { recordDeadLetter } from './shared/queue/dead-letter';
import { createDb } from './db/client';
import { releaseExpiredHolds, releaseAbandonedReservations } from './modules/ordering/inventory';
import { reconcilePendingPayments } from './modules/ordering/reconcile-payments';
import { createTicketSigner } from './modules/fulfillment/create-ticket-signer';
import { issueTicketsForOrder } from './modules/fulfillment/issue-tickets';
import { revokeTicketsForOrder } from './modules/fulfillment/revoke-tickets';
import { refundCancelledEventOrders } from './modules/ordering/cancel-event';
import { createSettlementProvider } from './modules/settlement/create-settlement-provider';
import { createMailProvider } from './modules/notifications/create-mail-provider';
import { sendOrderConfirmation } from './modules/notifications/send-confirmation';
import { sendInvitationEmail } from './modules/notifications/send-invitation';

const OUTBOX_POLL_MS = 1000; // how often the relay drains committed outbox rows into the queue

// Background worker process (separate from the API). Hosts pg-boss job handlers:
// the hold sweeper (§7.5) now, plus fulfillment + notifications as they land (Phase 4).
async function main() {
  // Route all worker `new Logger()` output through the structured (JSON in prod) logger (9.1), so
  // worker logs match the API's format on the log platform.
  Logger.overrideLogger(createAppLogger());
  const log = new Logger('Worker');
  const db = createDb();
  const boss = await createBoss();

  boss.on('error', (err) => {
    log.error('pg-boss error', err as Error);
    Sentry.captureException(err);
  });
  await boss.start();

  // Wrap a single-job handler: run it under the correlation id propagated from the originating
  // request (9.1) so the job's logs — and anything it enqueues in turn — share that id, and report
  // failures to Sentry (no-op without SENTRY_DSN) before re-throwing so pg-boss still retries.
  // Without the Sentry capture, a failing money/delivery job (issue-tickets, refunds…) would only
  // show up in the worker's stdout buffer.
  const job =
    <T extends object>(fn: (data: T) => Promise<void>): PgBoss.WorkHandler<T> =>
    async (jobs) => {
      for (const j of jobs) {
        await runWithJobCorrelation(j.data, async () => {
          try {
            await fn(j.data as T);
          } catch (err) {
            Sentry.captureException(err);
            throw err;
          }
        });
      }
    };

  // Scheduled jobs additionally send Sentry cron check-ins, so a sweeper that silently stops
  // running pages us — a stalled hold-sweeper means held inventory never returns to AVAILABLE. Each
  // run gets its own correlation id (9.1) so its logs (and anything it enqueues) are grouped.
  const monitored =
    (monitorSlug: string, fn: () => Promise<void>) =>
    async (): Promise<void> =>
      runWithRequestId(randomUUID(), async () => {
        const checkInId = Sentry.captureCheckIn({ monitorSlug, status: 'in_progress' });
        try {
          await fn();
          Sentry.captureCheckIn({ checkInId, monitorSlug, status: 'ok' });
        } catch (err) {
          Sentry.captureException(err); // capture details first, then mark the monitor failed
          Sentry.captureCheckIn({ checkInId, monitorSlug, status: 'error' });
          throw err;
        }
      });

  // pg-boss v10 requires each queue to exist before work/schedule/send (older versions
  // auto-created them; the schedule table has an FK to queue(name)). createQueue is
  // idempotent, so this is safe on every boot.
  for (const name of Object.values(JOB)) {
    await boss.createQueue(name);
  }

  // Durable money/delivery jobs (9.6): retry transient failures with backoff, then DEAD-LETTER the
  // payload so an exhausted job is captured + replayable, never silently lost. Each gets its own
  // dead-letter queue (so we know which job type died); a handler persists it + alerts. The
  // scheduled jobs (sweeps, reconcile) self-heal on their next run, so they don't need this.
  //
  // retryLimit is per-job: the idempotent jobs (unique-index / status-guard protected) retry safely;
  // send-invitation is NOT idempotent (it re-sends + re-logs on each run), so it gets retryLimit 0 —
  // fail once → dead-letter (visible + replayable) rather than risk 5 duplicate invite emails.
  const DURABLE_JOBS: { name: string; retryLimit: number }[] = [
    { name: JOB.ISSUE_TICKETS, retryLimit: 5 },
    { name: JOB.SEND_CONFIRMATION, retryLimit: 5 },
    { name: JOB.CANCEL_EVENT_REFUNDS, retryLimit: 5 },
    { name: JOB.REVOKE_TICKETS, retryLimit: 5 },
    { name: JOB.SEND_INVITATION, retryLimit: 0 },
  ];
  for (const { name, retryLimit } of DURABLE_JOBS) {
    const deadLetter = `${name}.dead`;
    await boss.createQueue(deadLetter);
    // updateQueue (not createQueue) so the policy applies even to queues created by an earlier deploy.
    await boss.updateQueue(name, { name, retryLimit, retryBackoff: retryLimit > 0, deadLetter });
    await boss.work(deadLetter, async (jobs) => {
      for (const job of jobs) await recordDeadLetter(db, { queue: name, jobId: job.id, data: job.data });
    });
  }

  // §7.5 — release expired (still-ACTIVE) holds back to AVAILABLE, every minute.
  await boss.work(
    JOB.SWEEP_HOLDS,
    monitored('sweep-holds', async () => {
      const { released } = await releaseExpiredHolds(db);
      if (released > 0) log.log(`Released ${released} expired hold(s)`);
    }),
  );
  await boss.schedule(JOB.SWEEP_HOLDS, '* * * * *');

  // §6 — reclaim RESERVED holds whose payment window lapsed without the order being PAID
  // (abandoned / failed checkout), returning inventory to AVAILABLE. Every minute.
  await boss.work(
    JOB.SWEEP_RESERVATIONS,
    monitored('sweep-reservations', async () => {
      const { released } = await releaseAbandonedReservations(db);
      if (released > 0) log.log(`Reclaimed ${released} abandoned reservation(s)`);
    }),
  );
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
      .catch((err) => {
        log.error('outbox relay error', err as Error);
        Sentry.captureException(err);
      })
      .finally(() => {
        draining = false;
      });
  }, OUTBOX_POLL_MS);
  relay.unref(); // don't keep the process alive on this timer alone

  // F11 — issue signed-QR tickets for a PAID order. Idempotent (unique order_item+seq index),
  // so pg-boss at-least-once delivery + outbox retries never double-issue. GCP KMS in prod,
  // LocalDevSigner otherwise (createTicketSigner).
  const signer = createTicketSigner();
  await boss.work(
    JOB.ISSUE_TICKETS,
    job<{ orderId: string }>(async ({ orderId }) => {
      const { issued } = await issueTicketsForOrder(db, signer, { orderId });
      if (issued > 0) log.log(`Issued ${issued} ticket(s) for order ${orderId}`);
    }),
  );

  // F10 — revoke an order's tickets after a full refund/cancellation, so they're rejected at the
  // door (revocation-list sync). Idempotent (revoked_at IS NULL guard); enqueued transactionally
  // with the order → REFUNDED write (HR-6).
  await boss.work(
    JOB.REVOKE_TICKETS,
    job<{ orderId: string; organizationId: string }>(async ({ orderId, organizationId }) => {
      const { revoked } = await revokeTicketsForOrder(db, { orderId, organizationId });
      if (revoked > 0) log.log(`Revoked ${revoked} ticket(s) for order ${orderId}`);
    }),
  );

  // F10 — when an event is cancelled, fully refund every paid order (which revokes its tickets).
  // Enqueued by catalog.cancelEvent (HR-6); idempotent + retried per-order via the Stripe key.
  const settlement = createSettlementProvider();
  await boss.work(
    JOB.CANCEL_EVENT_REFUNDS,
    job<{ eventId: string; organizationId: string; actorUserId: string }>(
      async ({ eventId, organizationId, actorUserId }) => {
        const { refunded } = await refundCancelledEventOrders(db, settlement, { eventId, organizationId, actorUserId });
        if (refunded > 0) log.log(`Refunded ${refunded} order(s) for cancelled event ${eventId}`);
      },
    ),
  );

  // 9.6 webhook safety-net — every 15 min, find PENDING_PAYMENT orders whose succeeded webhook
  // never arrived and finalize them from Stripe's truth (idempotent). A `recovered` count is a
  // real signal that webhook delivery is failing → alert; `diverged` = paid-but-sold-out → alert
  // (needs a refund). monitored() also sends a Sentry cron check-in if the job itself stops running.
  await boss.work(
    JOB.RECONCILE_PAYMENTS,
    monitored('reconcile-payments', async () => {
      const { checked, recovered, diverged, mismatched } = await reconcilePendingPayments(db, settlement);
      if (recovered > 0) {
        log.warn(`Reconciliation recovered ${recovered} lost-webhook order(s) of ${checked} checked`);
        Sentry.captureMessage(
          `Reconciliation recovered ${recovered} order(s) whose Stripe webhook was lost — check webhook delivery`,
          'warning',
        );
      }
      if (diverged > 0) {
        log.error(`Reconciliation found ${diverged} paid-but-unfulfillable order(s) — refund needed`);
        Sentry.captureMessage(`Reconciliation found ${diverged} paid-but-sold-out order(s) needing a refund`, 'error');
      }
      if (mismatched > 0) {
        log.error(`Reconciliation found ${mismatched} order(s) whose Stripe amount ≠ order amount — investigate`);
        Sentry.captureMessage(`Reconciliation found ${mismatched} amount-mismatched order(s) — possible tampering/bug`, 'error');
      }
    }),
  );
  await boss.schedule(JOB.RECONCILE_PAYMENTS, '*/15 * * * *');

  // Emails the buyer their receipt + ticket QR codes. Chained by issue-tickets (so the QRs
  // exist), idempotent on (order, kind). Resend in prod, console logger otherwise.
  const mail = createMailProvider();
  await boss.work(
    JOB.SEND_CONFIRMATION,
    job<{ orderId: string }>(async ({ orderId }) => {
      const { sent } = await sendOrderConfirmation(db, mail, { orderId });
      if (sent) log.log(`Sent order confirmation for ${orderId}`);
    }),
  );

  // Emails an org-invitation claim link (Phase 6 team management / admin onboarding). Enqueued
  // in-tx with the invitation; skips if the invite is no longer pending.
  await boss.work(
    JOB.SEND_INVITATION,
    job<{ invitationId: string }>(async ({ invitationId }) => {
      const { sent } = await sendInvitationEmail(db, mail, { invitationId });
      if (sent) log.log(`Sent invitation email for ${invitationId}`);
    }),
  );

  log.log('Worker started');

  const shutdown = async () => {
    log.log('Worker shutting down');
    clearInterval(relay);
    await boss.stop();
    await Sentry.close(2000); // flush buffered events before exit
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
