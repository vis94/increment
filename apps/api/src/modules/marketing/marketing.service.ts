import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { marketingConsent, checkoutDemographics, funnelEvents } from '../../db/schema/marketing';
import { CATALOG_PROVIDER, type CatalogProvider } from '../catalog/catalog-provider';
import type {
  MarketingProvider,
  RecordConsentInput,
  RecordCheckoutDemographicsInput,
  RecordServerFunnelEventInput,
} from './marketing-provider';

// Top-of-funnel steps a browser is allowed to self-report. Lower-funnel/conversion steps
// (HOLD_CREATED, PAYMENT_STARTED, PURCHASED) are written server-side from the saga only, so a
// client can never fabricate a conversion.
const CLIENT_FUNNEL_STEPS = ['EVENT_VIEWED', 'CHECKOUT_STARTED', 'ABANDONED'] as const;
type ClientFunnelStep = (typeof CLIENT_FUNNEL_STEPS)[number];

export interface IngestClientFunnelEventInput {
  eventId: string;
  step: ClientFunnelStep;
  sessionId: string;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  metadata?: Record<string, unknown>;
}

// Marketing context (§4): the can't-backfill capture layer — consent (HR-9), checkout
// demographics (PII), and the conversion funnel. Owns marketing_consent / checkout_demographics
// / funnel_events; reads catalog through the seam (HR-2) to map an event → its org (tenant).
@Injectable()
export class MarketingService implements MarketingProvider {
  private readonly log = new Logger(MarketingService.name);

  constructor(
    @Inject(DB) private readonly db: PgDatabase<any, any, any>,
    @Inject(CATALOG_PROVIDER) private readonly catalog: CatalogProvider,
  ) {}

  // HR-9 — append-only consent. Every grant/withdrawal is a new row; "current" is the latest.
  async recordConsent(input: RecordConsentInput): Promise<void> {
    await this.db.insert(marketingConsent).values({
      organizationId: input.organizationId,
      userId: input.userId,
      channel: input.channel,
      status: input.status,
      source: input.source,
      proofText: input.proofText ?? null,
      ipAddress: input.ipAddress ?? null,
    });
  }

  // One demographics record per order — idempotent on webhook/idempotency-key replay.
  async recordCheckoutDemographics(input: RecordCheckoutDemographicsInput): Promise<void> {
    await this.db
      .insert(checkoutDemographics)
      .values({
        organizationId: input.organizationId,
        orderId: input.orderId,
        buyerId: input.buyerId,
        postalCode: input.postalCode ?? null,
        ageBand: input.ageBand ?? null,
        heardFrom: input.heardFrom ?? null,
        attributes: input.attributes ?? {},
      })
      .onConflictDoNothing({ target: checkoutDemographics.orderId });
  }

  // Server-emitted lower-funnel step. Org (tenant) is resolved from the event via the catalog
  // seam; an unknown event is skipped rather than throwing — funnel capture is best-effort and
  // must never surface as a checkout error to the caller.
  async recordServerFunnelEvent(input: RecordServerFunnelEventInput): Promise<void> {
    const event = await this.catalog.getEvent(input.eventId);
    if (!event) {
      this.log.warn(`skipping funnel step ${input.step}: unknown event ${input.eventId}`);
      return;
    }
    await this.insertFunnelEvent({
      organizationId: event.organizationId,
      eventId: input.eventId,
      step: input.step,
      sessionId: input.sessionId ?? null,
      userId: input.userId ?? null,
      holdGroupId: input.holdGroupId ?? null,
      orderId: input.orderId ?? null,
      utmSource: input.utmSource ?? null,
      utmMedium: input.utmMedium ?? null,
      utmCampaign: input.utmCampaign ?? null,
      metadata: input.metadata ?? {},
    });
  }

  // Public client ingest (POST /funnel). Validates the step is client-reportable and the event
  // is a real PUBLISHED event before recording — the tenant is derived, never trusted from the
  // client. Used only by MarketingController (not part of the cross-context provider seam).
  async ingestClientFunnelEvent(input: IngestClientFunnelEventInput): Promise<void> {
    if (!input.eventId) throw new BadRequestException('eventId is required');
    if (!input.sessionId) throw new BadRequestException('sessionId is required');
    if (!CLIENT_FUNNEL_STEPS.includes(input.step))
      throw new BadRequestException(`step must be one of ${CLIENT_FUNNEL_STEPS.join(', ')}`);

    const event = await this.catalog.getEvent(input.eventId);
    if (!event || event.status !== 'PUBLISHED') throw new NotFoundException('event not found');

    await this.insertFunnelEvent({
      organizationId: event.organizationId,
      eventId: input.eventId,
      step: input.step,
      sessionId: input.sessionId,
      userId: null,
      holdGroupId: null,
      orderId: null,
      utmSource: input.utmSource ?? null,
      utmMedium: input.utmMedium ?? null,
      utmCampaign: input.utmCampaign ?? null,
      metadata: input.metadata ?? {},
    });
  }

  private async insertFunnelEvent(row: typeof funnelEvents.$inferInsert): Promise<void> {
    await this.db.insert(funnelEvents).values(row);
  }
}

// Marketing's DSAR seam (Phase 6, ADR-012). The consent history is a user's PII, so it's part of a
// data-subject export. Standalone (db-taking) so the support DSAR orchestrator can call it (HR-2).
export interface DsarConsentRecord {
  organizationId: string;
  channel: string;
  status: string;
  source: string;
  capturedAt: string | null;
}

export async function consentRecordsForUser(
  db: PgDatabase<any, any, any>,
  userId: string,
): Promise<DsarConsentRecord[]> {
  const rows = await db
    .select({
      organizationId: marketingConsent.organizationId,
      channel: marketingConsent.channel,
      status: marketingConsent.status,
      source: marketingConsent.source,
      capturedAt: marketingConsent.capturedAt,
    })
    .from(marketingConsent)
    .where(eq(marketingConsent.userId, userId))
    .orderBy(desc(marketingConsent.capturedAt));
  return rows.map((r) => ({
    organizationId: r.organizationId,
    channel: r.channel,
    status: r.status,
    source: r.source,
    capturedAt: r.capturedAt ? new Date(r.capturedAt).toISOString() : null,
  }));
}
