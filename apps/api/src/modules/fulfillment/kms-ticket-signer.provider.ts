import { KeyManagementServiceClient } from '@google-cloud/kms';
import { Logger } from '@nestjs/common';
import { kidForPublicJwk, publicKeyPemToJwk } from './jws';
import type { ActiveSigningKey, TicketSigner } from './ticket-signer';

// The ONLY file permitted to import the GCP Cloud KMS SDK (HR-8 / HR-1-style boundary, enforced
// by import-lint). Everything else uses TicketSigner. The Ed25519 private key lives in KMS and
// NEVER leaves it (HR-8) — we send the signing input to KMS and get back the signature.
//
// Setup: a Cloud KMS asymmetric-sign key with algorithm EC_SIGN_ED25519 (PureEdDSA). The env
// var GCP_KMS_KEY_NAME is the full cryptoKeyVersion resource name
// (projects/<p>/locations/<l>/keyRings/<r>/cryptoKeys/<k>/cryptoKeyVersions/<v>). Credentials
// come from GOOGLE_APPLICATION_CREDENTIALS (a service account with roles/cloudkms.signerVerifier).
export class KmsTicketSigner implements TicketSigner {
  private readonly log = new Logger('KmsTicketSigner');
  private readonly client: KeyManagementServiceClient;
  private readonly keyName: string;
  private cached?: ActiveSigningKey;

  constructor(keyName = process.env.GCP_KMS_KEY_NAME) {
    if (!keyName) throw new Error('GCP_KMS_KEY_NAME is required for KmsTicketSigner');
    this.keyName = keyName;
    this.client = new KeyManagementServiceClient();
  }

  async getActiveKey(): Promise<ActiveSigningKey> {
    if (this.cached) return this.cached;
    const [pub] = await this.client.getPublicKey({ name: this.keyName });
    if (!pub.pem) throw new Error('KMS getPublicKey returned no PEM');
    const publicJwk = publicKeyPemToJwk(pub.pem);
    this.cached = { kid: kidForPublicJwk(publicJwk), publicJwk, secretRef: this.keyName };
    this.log.log(`active signing key ${this.cached.kid} (${this.keyName})`);
    return this.cached;
  }

  async sign(kid: string, input: Buffer): Promise<Buffer> {
    const active = await this.getActiveKey();
    if (kid !== active.kid) throw new Error(`KMS signer has no key ${kid}`);
    // EC_SIGN_ED25519 is PureEdDSA: pass `data` (the raw message), NOT a pre-computed digest.
    // KMS returns the raw 64-byte Ed25519 signature (R||S) — no DER unwrap needed.
    const [res] = await this.client.asymmetricSign({ name: this.keyName, data: input });
    if (!res.signature) throw new Error('KMS asymmetricSign returned no signature');
    return Buffer.from(res.signature as Uint8Array);
  }
}
