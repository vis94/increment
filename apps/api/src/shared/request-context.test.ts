import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import { getRequestContext, getRequestId, requestContextMiddleware } from './request-context';
import { recordAudit } from './audit';

// Fake Drizzle db that captures what recordAudit inserts.
function fakeDb() {
  const rows: Record<string, unknown>[] = [];
  return {
    rows,
    insert: () => ({ values: async (v: Record<string, unknown>) => void rows.push(v) }),
  };
}

// Run `fn` inside the ALS scope the middleware would open for a request with this ip/UA. Returns the
// response headers the middleware set, so tests can assert the echoed correlation id.
function withRequest(
  ip: string | null,
  userAgent: string | undefined,
  fn: () => Promise<void>,
  headers: Record<string, string> = {},
) {
  const setHeaders: Record<string, string> = {};
  const req = { ip, headers: { 'user-agent': userAgent, ...headers } } as unknown as Request;
  const res = { setHeader: (k: string, v: string) => void (setHeaders[k.toLowerCase()] = v) } as never;
  return new Promise<Record<string, string>>((resolve, reject) => {
    requestContextMiddleware(req, res, () => {
      fn().then(() => resolve(setHeaders), reject);
    });
  });
}

test('recordAudit picks up de-spoofed ip + user-agent from the request context', async () => {
  const db = fakeDb();
  await withRequest('203.0.113.7', 'Mozilla/5.0 Test', () =>
    recordAudit(db as never, { action: 'refund.issue' }),
  );
  assert.equal(db.rows[0].ip, '203.0.113.7');
  assert.equal(db.rows[0].userAgent, 'Mozilla/5.0 Test');
});

test('an explicitly-passed ip/userAgent wins over the request context', async () => {
  const db = fakeDb();
  await withRequest('203.0.113.7', 'ctx-UA', () =>
    recordAudit(db as never, { action: 'x', ip: '10.0.0.1', userAgent: 'explicit-UA' }),
  );
  assert.equal(db.rows[0].ip, '10.0.0.1');
  assert.equal(db.rows[0].userAgent, 'explicit-UA');
});

test('outside a request (worker/system) there is no context and both are null', async () => {
  assert.equal(getRequestContext(), undefined);
  assert.equal(getRequestId(), undefined);
  const db = fakeDb();
  await recordAudit(db as never, { action: 'sweep.holds' });
  assert.equal(db.rows[0].ip, null);
  assert.equal(db.rows[0].userAgent, null);
});

test('a correlation id is generated when no inbound header, and echoed on the response', async () => {
  let seen: string | undefined;
  const headers = await withRequest('1.2.3.4', 'UA', async () => {
    seen = getRequestId();
  });
  assert.match(seen!, /^[0-9a-f-]{36}$/); // a generated UUID
  assert.equal(headers['x-request-id'], seen); // echoed back to the caller
});

test('a sane inbound x-request-id is honored so correlation spans the hop', async () => {
  let seen: string | undefined;
  const headers = await withRequest('1.2.3.4', 'UA', async () => {
    seen = getRequestId();
  }, { 'x-request-id': 'edge-abc.123_DEF' });
  assert.equal(seen, 'edge-abc.123_DEF');
  assert.equal(headers['x-request-id'], 'edge-abc.123_DEF');
});

test('an unsafe inbound x-request-id is rejected and a fresh id is generated (no log injection)', async () => {
  let seen: string | undefined;
  await withRequest('1.2.3.4', 'UA', async () => {
    seen = getRequestId();
  }, { 'x-request-id': 'bad id\nwith newline' });
  assert.notEqual(seen, 'bad id\nwith newline');
  assert.match(seen!, /^[0-9a-f-]{36}$/);
});
