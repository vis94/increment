import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import { getRequestContext, requestContextMiddleware } from './request-context';
import { recordAudit } from './audit';

// Fake Drizzle db that captures what recordAudit inserts.
function fakeDb() {
  const rows: Record<string, unknown>[] = [];
  return {
    rows,
    insert: () => ({ values: async (v: Record<string, unknown>) => void rows.push(v) }),
  };
}

// Run `fn` inside the ALS scope the middleware would open for a request with this ip/UA.
function withRequest(ip: string | null, userAgent: string | undefined, fn: () => Promise<void>) {
  const req = { ip, headers: { 'user-agent': userAgent } } as unknown as Request;
  return new Promise<void>((resolve, reject) => {
    requestContextMiddleware(req, {} as never, () => {
      fn().then(resolve, reject);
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
  const db = fakeDb();
  await recordAudit(db as never, { action: 'sweep.holds' });
  assert.equal(db.rows[0].ip, null);
  assert.equal(db.rows[0].userAgent, null);
});
