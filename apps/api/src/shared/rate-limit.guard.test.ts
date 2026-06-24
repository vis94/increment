import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { HttpException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { RateLimitGuard } from './rate-limit.guard';
import { __resetRateLimitStoreForTests } from './rate-limit.store';

// Force the in-memory store (no REDIS_URL) and a fresh singleton per test.
beforeEach(() => {
  delete process.env.REDIS_URL;
  __resetRateLimitStoreForTests();
});

function ctx(ip: string): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => ({ ip }) }) } as unknown as ExecutionContext;
}

test('guard allows up to the limit, then throws 429 (async, store-backed)', async () => {
  const guard = new RateLimitGuard({ bucket: 'b1', limit: 2, windowMs: 60_000 });
  assert.equal(await guard.canActivate(ctx('1.1.1.1')), true);
  assert.equal(await guard.canActivate(ctx('1.1.1.1')), true);
  await assert.rejects(
    () => guard.canActivate(ctx('1.1.1.1')),
    (e: unknown) => e instanceof HttpException && e.getStatus() === 429,
  );
});

test('guard limits are per-IP and per-bucket', async () => {
  const holds = new RateLimitGuard({ bucket: 'holds', limit: 1, windowMs: 60_000 });
  const orders = new RateLimitGuard({ bucket: 'orders', limit: 1, windowMs: 60_000 });

  assert.equal(await holds.canActivate(ctx('9.9.9.9')), true);
  await assert.rejects(() => holds.canActivate(ctx('9.9.9.9')), HttpException); // same ip+bucket over limit
  assert.equal(await holds.canActivate(ctx('8.8.8.8')), true, 'different ip — own bucket');
  assert.equal(await orders.canActivate(ctx('9.9.9.9')), true, 'same ip, different route bucket — independent');
});
