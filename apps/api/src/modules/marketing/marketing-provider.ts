// Public write seam for the Marketing context (HR-2). Other modules record consent / demographics
// / funnel steps ONLY through this interface — never by importing marketing's tables directly.
// MarketingService implements it; OrderingModule injects it for funnel capture. Consent and
// demographics are NOT captured at (often guest) checkout — they ride the account signup/profile
// and a post-purchase nudge (§12, 2026-06-17); these methods are the primitives those flows call.
// Mirrors the CatalogProvider seam pattern so the boundary is uniform across the monolith.

export type ConsentChannel = 'EMAIL' | 'SMS';
export type ConsentStatus = 'GRANTED' | 'WITHDRAWN';

// Funnel steps written by the SERVER (trusted). Top-of-funnel client steps are ingested through
// MarketingService.ingestClientFunnelEvent, not this seam — so conversions can't be spoofed.
export type ServerFunnelStep = 'HOLD_CREATED' | 'PAYMENT_STARTED' | 'PURCHASED';

export interface RecordConsentInput {
  organizationId: string; // tenant the buyer is opting in to (INV-3)
  userId: string; // the buyer (GUEST or REGISTERED)
  channel: ConsentChannel;
  status: ConsentStatus;
  source: string; // 'signup' | 'post_purchase_nudge' | 'preference_center' | 'import' | ...
  proofText?: string | null; // exact opt-in language shown at capture (proof of consent, HR-9)
  ipAddress?: string | null; // captured at opt-in — TCPA/express-consent evidence
}

export interface RecordCheckoutDemographicsInput {
  organizationId: string;
  orderId: string; // one demographics record per order (idempotent on replay)
  buyerId: string;
  postalCode?: string | null;
  ageBand?: string | null;
  heardFrom?: string | null;
  attributes?: Record<string, unknown>; // long-tail custom questions
}

export interface RecordServerFunnelEventInput {
  eventId: string; // org (tenant) is resolved from the event via the catalog seam
  step: ServerFunnelStep;
  sessionId?: string | null; // carried from the browser when known; null for webhook-emitted steps
  userId?: string | null;
  holdGroupId?: string | null;
  orderId?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  metadata?: Record<string, unknown>;
}

export const MARKETING_PROVIDER = Symbol('MARKETING_PROVIDER');

export interface MarketingProvider {
  // Append a consent row (append-only history; latest by capturedAt is "current"). HR-9.
  recordConsent(input: RecordConsentInput): Promise<void>;
  // Upsert-by-order checkout demographics (PII — wired into DSAR export/delete later, INV-9).
  recordCheckoutDemographics(input: RecordCheckoutDemographicsInput): Promise<void>;
  // Append a server-emitted funnel step (lower funnel). Org derived from the event.
  recordServerFunnelEvent(input: RecordServerFunnelEventInput): Promise<void>;
}
