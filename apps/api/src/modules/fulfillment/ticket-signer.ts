import type { Ed25519PublicJwk } from './jws';

// The ticket-signing seam (ADR-009, HR-8). Everything outside the fulfillment module talks to
// signing through this interface — the actual private key lives in GCP Cloud KMS in prod
// (KmsTicketSigner) or an in-process Ed25519 key in dev/tests (LocalDevSigner), selected in
// fulfillment.module.ts exactly like SettlementModule picks Stripe vs Fake. The key material
// is purely cryptographic here; persisting the public key into `signing_keys` (so the JWKS
// endpoint and tickets.kid FK work) is the FulfillmentService's job, not the signer's.

export const TICKET_SIGNER = Symbol('TICKET_SIGNER');

// Identity of the currently-active signing key — its kid (embedded in every ticket token),
// its public JWK (served to scanners), and a pointer to where the private key lives (the KMS
// resource name, or 'local-dev'). The private key itself is NEVER exposed (HR-8).
export interface ActiveSigningKey {
  kid: string;
  publicJwk: Ed25519PublicJwk;
  secretRef: string;
}

export interface TicketSigner {
  /** The active key (kid + public JWK + secretRef). Cached by the provider. */
  getActiveKey(): Promise<ActiveSigningKey>;

  /**
   * Sign the raw `signingInput` bytes with the private key for `kid`, returning the raw
   * 64-byte Ed25519 signature (R||S, NOT DER). PureEdDSA — the signer receives the message,
   * not a pre-computed digest.
   */
  sign(kid: string, signingInput: Buffer): Promise<Buffer>;
}
