// Offline ticket-token verification for the door scanner (ADR-009). Mirrors the server's
// jws.ts but VERIFY-ONLY and browser-side: a scanner proves a QR is genuine with just the
// cached public key — no network. Uses WebCrypto Ed25519 where available, falling back to the
// pure-JS @noble/ed25519 for older browsers.
import * as nobleEd from '@noble/ed25519';

export interface TokenPayload {
  ticket_id: string;
  event_id: string;
  ticket_type_id: string;
  issued_at: number;
}

export interface ParsedToken {
  kid: string;
  payload: TokenPayload;
  signingInput: Uint8Array;
  signature: Uint8Array;
}

export function b64urlToBytes(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const b64 = (s + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const enc = new TextEncoder();

// Split a compact JWS into parts without verifying. Returns null on any structural problem.
export function parseToken(token: string): ParsedToken | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0]))) as { alg: string; kid: string };
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1]))) as TokenPayload;
    if (header.alg !== 'EdDSA' || !header.kid || !payload.ticket_id) return null;
    return {
      kid: header.kid,
      payload,
      signingInput: enc.encode(`${parts[0]}.${parts[1]}`),
      signature: b64urlToBytes(parts[2]),
    };
  } catch {
    return null;
  }
}

let webcryptoEd25519: boolean | null = null;

async function tryWebCryptoVerify(parsed: ParsedToken, jwkX: string): Promise<boolean | null> {
  if (webcryptoEd25519 === false) return null;
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: jwkX }, { name: 'Ed25519' }, false, [
      'verify',
    ]);
    webcryptoEd25519 = true;
    // The Uint8Arrays are ArrayBuffer-backed at runtime; the cast satisfies the stricter
    // BufferSource (ArrayBufferView<ArrayBuffer>) type in recent TS DOM libs.
    return crypto.subtle.verify(
      'Ed25519',
      key,
      parsed.signature as unknown as BufferSource,
      parsed.signingInput as unknown as BufferSource,
    );
  } catch {
    webcryptoEd25519 = false; // not supported in this browser — use the noble fallback
    return null;
  }
}

// Verify a parsed token against an Ed25519 public JWK `x` (base64url). Tries WebCrypto first,
// then @noble/ed25519.
export async function verifyToken(parsed: ParsedToken, jwkX: string): Promise<boolean> {
  const viaWebCrypto = await tryWebCryptoVerify(parsed, jwkX);
  if (viaWebCrypto !== null) return viaWebCrypto;
  try {
    return await nobleEd.verifyAsync(parsed.signature, parsed.signingInput, b64urlToBytes(jwkX));
  } catch {
    return false;
  }
}
