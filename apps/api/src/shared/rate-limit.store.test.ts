import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryRateLimitStore, RedisRateLimitStore } from './rate-limit.store';

test('in-memory store: allows up to the limit per key, then blocks; keys are independent', async () => {
  const s = new InMemoryRateLimitStore();
  assert.equal(await s.hit('holds:1.2.3.4', 2, 60_000), true);
  assert.equal(await s.hit('holds:1.2.3.4', 2, 60_000), true);
  assert.equal(await s.hit('holds:1.2.3.4', 2, 60_000), false, 'over the limit');
  assert.equal(await s.hit('holds:9.9.9.9', 2, 60_000), true, 'a different ip has its own bucket');
});

test('in-memory store: different (limit,window) configs are isolated', async () => {
  const s = new InMemoryRateLimitStore();
  // Same key string, different config ⇒ separate limiters, so this does not consume the other.
  assert.equal(await s.hit('k', 1, 60_000), true);
  assert.equal(await s.hit('k', 1, 60_000), false);
  assert.equal(await s.hit('k', 5, 60_000), true, 'the 5/min config has its own counter');
});

test('redis store: allows while count <= limit, blocks above (atomic INCR)', async () => {
  let count = 0;
  const fakeRedis = { eval: async () => ++count }; // each call increments, like INCR
  const s = new RedisRateLimitStore(fakeRedis);
  assert.equal(await s.hit('orders:ip', 2, 60_000), true); // 1
  assert.equal(await s.hit('orders:ip', 2, 60_000), true); // 2
  assert.equal(await s.hit('orders:ip', 2, 60_000), false); // 3 > 2
});

test('redis store: FAILS OPEN — a backend error allows the request (never blocks checkout)', async () => {
  const brokenRedis = { eval: async () => { throw new Error('ECONNREFUSED'); } };
  const s = new RedisRateLimitStore(brokenRedis);
  assert.equal(await s.hit('orders:ip', 1, 60_000), true, 'Redis down ⇒ allow, not block');
});
