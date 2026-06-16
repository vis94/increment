import { createHash, createPublicKey, verify as cryptoVerify, type JsonWebKey } from 'node:crypto';

// ─── Compact-JWS (EdDSA) ticket tokens (ADR-009) ──────────────────────────────
// A ticket's QR encodes a standard compact JWS signed with Ed25519, so a door scanner can
// prove authenticity OFFLINE using only the public key — no network call. We assemble the
// JWS by hand (header.payload.signature) because the private key never lives in-process:
// the TicketSigner signs the raw `signingInput` bytes (in KMS, in prod), and we base64url
// the returned 64-byte signature. Verification is standard PureEdDSA and interoperates with
// WebCrypto `crypto.subtle.verify('Ed25519', …)` in the browser scanner.

export interface JwsHeader {
  alg: 'EdDSA';
  typ: 'JWT';
  kid: string;
}

// The signed ticket claims (ADR-009 §"Signed token payload"). Deliberately minimal — no PII
// in the QR; the server resolves attendee/order details from `ticket_id` at scan time.
export interface TicketTokenPayload {
  ticket_id: string;
  event_id: string;
  ticket_type_id: string;
  issued_at: number; // unix seconds
}

// Ed25519 public key in JWK form (RFC 8037 OKP). This is what the JWKS endpoint serves and
// the scanner caches.
export interface Ed25519PublicJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string; // base64url of the 32-byte public key
}

export function b64urlEncode(data: Buffer | Uint8Array | string): string {
  return Buffer.from(data as Buffer).toString('base64url');
}

export function b64urlDecode(s: string): Buffer {
  return Buffer.from(s, 'base64url');
}

// The bytes a signer must sign: base64url(header) + "." + base64url(payload).
export function signingInput(header: JwsHeader, payload: TicketTokenPayload): Buffer {
  const h = b64urlEncode(JSON.stringify(header));
  const p = b64urlEncode(JSON.stringify(payload));
  return Buffer.from(`${h}.${p}`, 'utf8');
}

// Assemble the final compact JWS from the signing input and the raw signature bytes.
export function assembleCompactJws(input: Buffer, signature: Buffer | Uint8Array): string {
  return `${input.toString('utf8')}.${b64urlEncode(signature)}`;
}

// Stable, provider-agnostic key id derived from the public key itself — so the SAME key gets
// the SAME kid whether it lives in KMS or the local-dev signer, and rotating the key changes
// the kid automatically.
export function kidForPublicJwk(jwk: Ed25519PublicJwk): string {
  return createHash('sha256').update(b64urlDecode(jwk.x)).digest('base64url').slice(0, 16);
}

// Convert a PEM/DER SubjectPublicKeyInfo Ed25519 public key (what GCP KMS returns) into a JWK.
export function publicKeyPemToJwk(pem: string): Ed25519PublicJwk {
  const jwk = createPublicKey(pem).export({ format: 'jwk' }) as Record<string, string>;
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || !jwk.x) {
    throw new Error(`expected an Ed25519 OKP public key, got ${jwk.kty}/${jwk.crv}`);
  }
  return { kty: 'OKP', crv: 'Ed25519', x: jwk.x };
}

export interface ParsedTicketToken {
  header: JwsHeader;
  payload: TicketTokenPayload;
  signingInput: Buffer;
  signature: Buffer;
}

// Split a compact JWS without verifying it. Returns null on any structural problem.
export function parseCompactJws(token: string): ParsedTicketToken | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  try {
    const header = JSON.parse(b64urlDecode(h).toString('utf8')) as JwsHeader;
    const payload = JSON.parse(b64urlDecode(p).toString('utf8')) as TicketTokenPayload;
    if (header.alg !== 'EdDSA' || !header.kid) return null;
    return {
      header,
      payload,
      signingInput: Buffer.from(`${h}.${p}`, 'utf8'),
      signature: b64urlDecode(s),
    };
  } catch {
    return null;
  }
}

// Verify a parsed token's signature against an Ed25519 public JWK (server-side defense-in-depth;
// the browser scanner does the equivalent with WebCrypto offline).
export function verifyTicketToken(parsed: ParsedTicketToken, jwk: Ed25519PublicJwk): boolean {
  const key = createPublicKey({ key: jwk as unknown as JsonWebKey, format: 'jwk' });
  return cryptoVerify(null, parsed.signingInput, key, parsed.signature);
}
