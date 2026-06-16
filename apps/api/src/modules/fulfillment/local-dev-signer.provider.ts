import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { kidForPublicJwk, type Ed25519PublicJwk } from './jws';
import type { ActiveSigningKey, TicketSigner } from './ticket-signer';

// Dev/test ticket signer (mirrors FakeSettlementProvider). Selected when GCP_KMS_KEY_NAME is
// unset, so the whole fulfillment path runs end-to-end with no cloud KMS — PGlite tests issue
// and verify real Ed25519 tokens against an in-process key. Never selected in production
// (GCP_KMS_KEY_NAME is always set there). The private key stays in this process only.
//
// Key source: TICKET_SIGNING_KEY_PEM (a PKCS8 Ed25519 private key, raw PEM or base64-of-PEM)
// gives a STABLE key across restarts — use it on staging so issued tokens stay verifiable.
// Unset ⇒ an ephemeral key is generated per process (fine for tests: the same instance signs
// and serves its public key via the JWKS endpoint).
export class LocalDevSigner implements TicketSigner {
  private readonly log = new Logger('LocalDevSigner');
  private readonly privateKey: KeyObject;
  private readonly active: ActiveSigningKey;

  constructor(pem = process.env.TICKET_SIGNING_KEY_PEM) {
    if (pem) {
      const decoded = pem.includes('BEGIN') ? pem : Buffer.from(pem, 'base64').toString('utf8');
      this.privateKey = createPrivateKey(decoded);
    } else {
      this.privateKey = generateKeyPairSync('ed25519').privateKey;
      this.log.warn('no TICKET_SIGNING_KEY_PEM — generated an ephemeral Ed25519 key (dev/tests only)');
    }
    const jwk = createPublicKey(this.privateKey).export({ format: 'jwk' }) as Record<string, string>;
    const publicJwk: Ed25519PublicJwk = { kty: 'OKP', crv: 'Ed25519', x: jwk.x };
    this.active = { kid: kidForPublicJwk(publicJwk), publicJwk, secretRef: 'local-dev' };
  }

  async getActiveKey(): Promise<ActiveSigningKey> {
    return this.active;
  }

  async sign(kid: string, input: Buffer): Promise<Buffer> {
    if (kid !== this.active.kid) throw new Error(`local-dev signer has no key ${kid}`);
    return cryptoSign(null, input, this.privateKey); // null algorithm ⇒ PureEdDSA, raw 64-byte sig
  }
}
