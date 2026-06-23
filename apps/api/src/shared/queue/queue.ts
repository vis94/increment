// Queue abstraction (ADR-006). pg-boss sits behind this interface so a Redis-backed
// queue (e.g. BullMQ) can be swapped in later for high-throughput fan-out.

export const JOB = {
  ISSUE_TICKETS: 'issue-tickets',
  SEND_CONFIRMATION: 'send-confirmation',
  REVOKE_TICKETS: 'revoke-tickets', // Phase 5: revoke an order's tickets on full refund/cancellation
  CANCEL_EVENT_REFUNDS: 'cancel-event-refunds', // Phase 5: refund every paid order of a cancelled event
  SEND_INVITATION: 'send-invitation', // Phase 6: email an org-invitation claim link
  SWEEP_HOLDS: 'sweep-holds',
  SWEEP_RESERVATIONS: 'sweep-reservations',
  RECONCILE_PAYMENTS: 'reconcile-payments', // 9.6: recover orders whose succeeded webhook was lost
} as const;

export type JobName = (typeof JOB)[keyof typeof JOB];

export interface Queue {
  /** Enqueue a job for asynchronous processing. */
  send<T extends object>(job: JobName, data: T): Promise<void>;

  // Phase 2 (HR-6): a transactional enqueue variant that participates in the SAME
  // Drizzle transaction as the triggering state write (e.g. order → PAID), so a paid
  // order can never be left without its follow-up work. Implemented when the checkout
  // saga is wired; the signature will accept a transaction/executor handle.
}
