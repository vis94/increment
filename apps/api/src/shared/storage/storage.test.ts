import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalStorageProvider } from './local-storage.provider';
import { buildJwtAssertion } from './gcs-storage.provider';

function b64urlToJson(seg: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
}

test('buildJwtAssertion signs a verifiable RS256 JWT with the right GCS claims', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const now = 1_700_000_000;

  const jwt = buildJwtAssertion({ client_email: 'svc@increment.iam', private_key: pem }, now);
  const [header, claims, signature] = jwt.split('.');

  // Signature verifies against the SA public key over header.claims (proves correct RS256 signing).
  const ok = createVerify('RSA-SHA256')
    .update(`${header}.${claims}`)
    .verify(publicKey, Buffer.from(signature.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
  assert.equal(ok, true, 'JWT signature must verify');

  assert.deepEqual(b64urlToJson(header), { alg: 'RS256', typ: 'JWT' });
  const c = b64urlToJson(claims);
  assert.equal(c.iss, 'svc@increment.iam');
  assert.equal(c.aud, 'https://oauth2.googleapis.com/token');
  assert.equal(c.scope, 'https://www.googleapis.com/auth/devstorage.read_write');
  assert.equal(c.iat, now);
  assert.equal(c.exp, now + 3600);
});

test('LocalStorageProvider writes the bytes and returns a public /uploads URL', async () => {
  const dir = path.join(os.tmpdir(), `inc-storage-${process.pid}`);
  const prevDir = process.env.STORAGE_LOCAL_DIR;
  const prevUrl = process.env.PUBLIC_API_URL;
  process.env.STORAGE_LOCAL_DIR = dir;
  process.env.PUBLIC_API_URL = 'http://localhost:3000';
  try {
    const provider = new LocalStorageProvider();
    const data = Buffer.from('hello-bytes');
    const { url } = await provider.put({
      key: 'events/org1/abc.png',
      data,
      contentType: 'image/png',
    });
    assert.equal(url, 'http://localhost:3000/uploads/events/org1/abc.png');
    assert.deepEqual(await readFile(path.join(dir, 'events/org1/abc.png')), data);
  } finally {
    await rm(dir, { recursive: true, force: true });
    process.env.STORAGE_LOCAL_DIR = prevDir;
    process.env.PUBLIC_API_URL = prevUrl;
  }
});
