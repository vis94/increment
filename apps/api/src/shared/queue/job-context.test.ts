import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORRELATION_KEY, correlationFromData, runWithJobCorrelation, stripCorrelation, withCorrelation } from './job-context';
import { getRequestId } from '../request-context';

test('withCorrelation merges the id under the reserved key, or leaves data untouched when absent', () => {
  assert.deepEqual(withCorrelation({ orderId: 'o1' }, 'req-1'), { orderId: 'o1', [CORRELATION_KEY]: 'req-1' });
  assert.deepEqual(withCorrelation({ orderId: 'o1' }, null), { orderId: 'o1' });
  assert.deepEqual(withCorrelation({ orderId: 'o1' }, undefined), { orderId: 'o1' });
});

test('correlationFromData reads the propagated id, else generates a fresh one', () => {
  assert.equal(correlationFromData({ orderId: 'o1', [CORRELATION_KEY]: 'req-2' }), 'req-2');
  assert.match(correlationFromData({ orderId: 'o1' }), /^[0-9a-f-]{36}$/); // a fresh UUID
  assert.match(correlationFromData(null), /^[0-9a-f-]{36}$/);
});

test('runWithJobCorrelation runs the body under the propagated id', async () => {
  let seen: string | undefined;
  await runWithJobCorrelation({ [CORRELATION_KEY]: 'req-3' }, async () => {
    seen = getRequestId();
  });
  assert.equal(seen, 'req-3');
});

test('runWithJobCorrelation falls back to a fresh per-run id when none was propagated', async () => {
  let seen: string | undefined;
  await runWithJobCorrelation({ orderId: 'o1' }, async () => {
    seen = getRequestId();
  });
  assert.match(seen!, /^[0-9a-f-]{36}$/);
});

test('stripCorrelation removes the reserved key, leaving other payloads untouched', () => {
  assert.deepEqual(stripCorrelation({ orderId: 'o1', [CORRELATION_KEY]: 'req-1' }), { orderId: 'o1' });
  assert.deepEqual(stripCorrelation({ orderId: 'o1' }), { orderId: 'o1' });
  assert.deepEqual(stripCorrelation(null), null);
});
