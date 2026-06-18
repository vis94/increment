import { eq, sql } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { organizationInvitations, organizations, roles } from '../../db/schema/identity';
import { notifications } from '../../db/schema/notifications';
import {
  invitationHtml,
  invitationSubject,
  invitationText,
  type InvitationEmailModel,
} from './email-templates';
import type { MailProvider } from './mail-provider';

type AnyDb = PgDatabase<any, any, any>;

const KIND = 'org_invitation';

// ─── send-invitation worker (Phase 6, HR-6) ───────────────────────────────────
// Emails an org-invitation claim link. Enqueued in-tx with the invitation insert. Skips quietly
// if the invitation is no longer PENDING (revoked/accepted/expired before the email drained), so
// a claimed invite never gets a stale "accept" mail. The send is a network call OUTSIDE any tx
// (HR-4); delivery state is recorded in the notifications log for support.
export async function sendInvitationEmail(
  db: AnyDb,
  mail: MailProvider,
  params: { invitationId: string },
): Promise<{ sent: boolean; skipped?: string }> {
  const [inv] = await db
    .select({
      id: organizationInvitations.id,
      email: organizationInvitations.email,
      token: organizationInvitations.token,
      status: organizationInvitations.status,
      orgName: organizations.name,
      roleName: roles.name,
    })
    .from(organizationInvitations)
    .innerJoin(organizations, eq(organizations.id, organizationInvitations.organizationId))
    .innerJoin(roles, eq(roles.id, organizationInvitations.roleId))
    .where(eq(organizationInvitations.id, params.invitationId));

  if (!inv) throw new Error(`send-invitation: invitation ${params.invitationId} not found`);
  if (inv.status !== 'PENDING') return { sent: false, skipped: `status ${inv.status}` };

  const base = process.env.WEB_APP_URL ?? 'http://localhost:3000';
  const model: InvitationEmailModel = {
    organizationName: inv.orgName,
    roleName: inv.roleName,
    claimUrl: `${base}/invite?token=${encodeURIComponent(inv.token)}`,
  };

  // Record the send attempt in the delivery log (support trail). Invitations aren't order-keyed,
  // so the (order, kind) unique index doesn't apply — a retry may append another log row, which is
  // acceptable for a benign claim-link resend.
  const [log] = await db
    .insert(notifications)
    .values({ channel: 'EMAIL', kind: KIND, toAddress: inv.email, status: 'QUEUED' })
    .returning({ id: notifications.id });

  try {
    const res = await mail.send({
      to: inv.email,
      subject: invitationSubject(model),
      html: invitationHtml(model),
      text: invitationText(model),
      kind: KIND,
    });
    await db
      .update(notifications)
      .set({ status: 'SENT', providerMessageId: res.providerMessageId, sentAt: sql`now()` })
      .where(eq(notifications.id, log.id));
    return { sent: true };
  } catch (e) {
    await db
      .update(notifications)
      .set({ status: 'FAILED', error: (e as Error).message })
      .where(eq(notifications.id, log.id));
    throw e;
  }
}
