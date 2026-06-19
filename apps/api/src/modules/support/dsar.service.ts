import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { recordAudit } from '../../shared/audit';
import { anonymizeUser, getProfile, type UserProfile } from '../identity/org.service';
import { OrderReportingService, type SupportOrderRow } from '../ordering/reporting.service';
import { anonymizeAttendeePiiForBuyer, ticketsForBuyerDsar, type DsarTicket } from '../fulfillment/dsar';
import { consentRecordsForUser, type DsarConsentRecord } from '../marketing/marketing.service';

type AnyDb = PgDatabase<any, any, any>;

export interface DsarExport {
  profile: UserProfile;
  orders: SupportOrderRow[];
  tickets: DsarTicket[];
  consent: DsarConsentRecord[];
  exportedAt: string;
}

// GDPR/CCPA data-subject requests (Phase 6, ADR-012). Like the rest of support, this owns no
// tables — it assembles/erases a user's PII across contexts strictly through their seams (HR-2) and
// audit-logs the action (INV-9). Authorization is the controller's permission gate (pii:export /
// pii:erase). `exportedAt` is stamped by the caller (Date is fine in app code).
@Injectable()
export class DsarService {
  constructor(
    @Inject(DB) private readonly db: AnyDb,
    private readonly reporting: OrderReportingService,
  ) {}

  async exportUser(input: { userId: string; actorUserId: string; ip: string | null }): Promise<DsarExport> {
    const profile = await getProfile(this.db, input.userId);
    if (!profile) throw new NotFoundException('user not found');

    const [orders, tickets, consent] = await Promise.all([
      this.reporting.supportOrdersForUser(input.userId),
      ticketsForBuyerDsar(this.db, input.userId),
      consentRecordsForUser(this.db, input.userId),
    ]);

    await recordAudit(this.db, {
      action: 'pii.export',
      actorUserId: input.actorUserId,
      actorType: 'ADMIN',
      targetType: 'user',
      targetId: input.userId,
      ip: input.ip,
    });

    return { profile, orders, tickets, consent, exportedAt: new Date().toISOString() };
  }

  // Right to erasure: anonymize the user + scrub attendee PII on their tickets, atomically with the
  // audit row. Financial rows (orders/payments) remain, de-identified by the (now-anonymized) user.
  async eraseUser(input: {
    userId: string;
    actorUserId: string;
    ip: string | null;
  }): Promise<{ erased: true; ticketsScrubbed: number }> {
    const profile = await getProfile(this.db, input.userId);
    if (!profile) throw new NotFoundException('user not found');

    return this.db.transaction(async (tx) => {
      const ok = await anonymizeUser(tx, input.userId);
      if (!ok) throw new NotFoundException('user not found');
      const ticketsScrubbed = await anonymizeAttendeePiiForBuyer(tx, input.userId);
      await recordAudit(tx, {
        action: 'pii.erase',
        actorUserId: input.actorUserId,
        actorType: 'ADMIN',
        targetType: 'user',
        targetId: input.userId, // an internal pseudonymous id — no erased PII is copied into the log
        metadata: { ticketsScrubbed },
        ip: input.ip,
      });
      return { erased: true as const, ticketsScrubbed };
    });
  }
}
