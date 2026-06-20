import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PutObject, StorageProvider } from './storage-provider';

// Prod storage: uploads to a GCS bucket using Node's NATIVE fetch (undici) + a self-signed JWT for
// the OAuth2 token exchange. We deliberately do NOT use @google-cloud/storage: its bundled node-fetch
// HTTP client throws ERR_STREAM_PREMATURE_CLOSE on the token endpoint under Node 22 in our container.
// Requires GCS_BUCKET + a service-account key file at GOOGLE_APPLICATION_CREDENTIALS (public-read
// bucket). Lazily constructed via create-storage-provider so dev/tests never touch it.

interface SaCreds {
  client_email: string;
  private_key: string;
}

function base64url(b: Buffer): string {
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Build the signed JWT bearer assertion for the GCS OAuth2 token exchange (RS256). Exported for
// unit testing — the signature must verify against the SA's public key and carry the right claims.
export function buildJwtAssertion(creds: SaCreds, nowSec: number): string {
  const header = base64url(Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const claims = base64url(
    Buffer.from(
      JSON.stringify({
        iss: creds.client_email,
        scope: 'https://www.googleapis.com/auth/devstorage.read_write',
        aud: 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  const signature = base64url(createSign('RSA-SHA256').update(signingInput).sign(creds.private_key));
  return `${signingInput}.${signature}`;
}

export class GcsStorageProvider implements StorageProvider {
  private readonly bucket = process.env.GCS_BUCKET!;
  private creds?: SaCreds;
  private cachedToken?: { value: string; expMs: number };

  private loadCreds(): SaCreds {
    if (this.creds) return this.creds;
    const path = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!path) throw new Error('GOOGLE_APPLICATION_CREDENTIALS is not set');
    const json = JSON.parse(readFileSync(path, 'utf8')) as SaCreds;
    if (!json.client_email || !json.private_key)
      throw new Error('service-account key is missing client_email/private_key');
    this.creds = json;
    return json;
  }

  private async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.cachedToken && this.cachedToken.expMs > now + 60_000) return this.cachedToken.value;

    const assertion = buildJwtAssertion(this.loadCreds(), Math.floor(now / 1000));
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });
    if (!res.ok) throw new Error(`GCS token exchange failed: ${res.status} ${await res.text()}`);
    const data = (await res.json()) as { access_token: string; expires_in: number };
    this.cachedToken = { value: data.access_token, expMs: now + data.expires_in * 1000 };
    return data.access_token;
  }

  async put({ key, data, contentType }: PutObject): Promise<{ url: string }> {
    const token = await this.getAccessToken();
    const uploadUrl =
      `https://storage.googleapis.com/upload/storage/v1/b/${this.bucket}/o` +
      `?uploadType=media&name=${encodeURIComponent(key)}`;
    const res = await fetch(uploadUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
      body: new Uint8Array(data),
    });
    if (!res.ok) throw new Error(`GCS upload failed: ${res.status} ${await res.text()}`);
    const base =
      process.env.GCS_PUBLIC_BASE_URL?.replace(/\/+$/, '') ??
      `https://storage.googleapis.com/${this.bucket}`;
    return { url: `${base}/${key}` };
  }
}
