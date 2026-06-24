import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SlidingWindowLimiter } from './rate-limit.store';

test('allows up to the limit, then blocks further requests in the window', () => {
  const l = new SlidingWindowLimiter(3, 1000);
  const t = 10_000;
  assert.equal(l.check('ip', t), true);
  assert.equal(l.check('ip', t), true);
  assert.equal(l.check('ip', t), true);
  assert.equal(l.check('ip', t), false, '4th request in the window is blocked');
  assert.equal(l.check('ip', t), false, 'stays blocked while over the limit');
});

test('the window slides — old hits age out and capacity returns', () => {
  const l = new SlidingWindowLimiter(2, 1000);
  assert.equal(l.check('ip', 0), true);
  assert.equal(l.check('ip', 500), true);
  assert.equal(l.check('ip', 600), false, '3rd within the 1s window blocked');
  assert.equal(l.check('ip', 1600), true, 'earlier hits (0,500) have expired → allowed again');
});

test('limits are per-key (per IP) and independent', () => {
  const l = new SlidingWindowLimiter(1, 1000);
  assert.equal(l.check('a', 0), true);
  assert.equal(l.check('b', 0), true, 'a different IP has its own bucket');
  assert.equal(l.check('a', 0), false, 'same IP is now over its limit');
});
