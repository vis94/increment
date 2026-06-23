import { eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { notifications, emailSuppressions } from '../../db/schema/notifications';
import type { MailEvent } from './mail-provider';

type AnyDb = PgDatabase<any, any, any>;

export interface HandleMailEventResult {
  suppressed: boolean; // a hard bounce / complaint that added an address to the suppression list
  notificationKind: string | null; // the kind of the correlated message (for alerting on tickets)
}

// Apply an ESP delivery event (already verified by the provider): update the matching notifications
// row's delivery status, and on a hard bounce / complaint add the address to the suppression list so
// we stop emailing it. Idempotent — replays just re-set the same status / no-op the suppression.
export async function handleMailEvent(db: AnyDb, event: MailEvent): Promise<HandleMailEventResult> {
  const email = event.email.trim().toLowerCase();
  if (event.type === 'other' || !email) return { suppressed: false, notificationKind: null };

  const status = event.type === 'delivered' ? 'DELIVERED' : 'BOUNCED'; // enum has no COMPLAINED
  const error = event.type === 'delivered' ? null : `${event.type}${event.detail ? `: ${event.detail}` : ''}`;

  // Correlate to the message we sent (Resend's email_id == our providerMessageId) and update it.
  let notificationKind: string | null = null;
  if (event.providerMessageId) {
    const rows = await db
      .update(notifications)
      .set({ status, error })
      .where(eq(notifications.providerMessageId, event.providerMessageId))
      .returning({ kind: notifications.kind });
    notificationKind = rows[0]?.kind ?? null;
  }

  if (event.type === 'bounced' || event.type === 'complained') {
    const reason = event.type === 'complained' ? 'complaint' : 'hard_bounce';
    await db
      .insert(emailSuppressions)
      .values({ email, reason, detail: event.detail ?? null })
      .onConflictDoNothing({ target: emailSuppressions.email });
    return { suppressed: true, notificationKind };
  }

  return { suppressed: false, notificationKind };
}
