import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import { createAppLogger } from './logger';
import { requestContextMiddleware } from './request-context';

// Capture what the logger writes to stdout (ConsoleLogger json mode uses process.stdout.write).
function captureStdout(fn: () => void): string {
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  process.stdout.write = ((chunk: any) => (chunks.push(String(chunk)), true)) as typeof process.stdout.write;
  try {
    fn();
  } finally {
    process.stdout.write = orig;
  }
  return chunks.join('');
}

// Force JSON mode for the duration of `fn` (default is pretty in dev/tests).
function withJsonFormat<T>(fn: () => T): T {
  const prev = process.env.LOG_FORMAT;
  process.env.LOG_FORMAT = 'json';
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.LOG_FORMAT;
    else process.env.LOG_FORMAT = prev;
  }
}

test('json logger stamps the correlation id from the request scope', () => {
  const record = withJsonFormat(() => {
    const logger = createAppLogger();
    const req = { ip: null, headers: { 'x-request-id': 'req-xyz' } } as unknown as Request;
    let raw = '';
    requestContextMiddleware(req, { setHeader() {} } as never, () => {
      raw = captureStdout(() => logger.log('hello world', 'TestCtx'));
    });
    return JSON.parse(raw);
  });
  assert.equal(record.requestId, 'req-xyz');
  assert.equal(record.message, 'hello world');
  assert.equal(record.context, 'TestCtx');
  assert.equal(record.level, 'log');
});

test('json logger omits requestId outside a request scope (worker/system)', () => {
  const record = withJsonFormat(() => {
    const logger = createAppLogger();
    return JSON.parse(captureStdout(() => logger.log('worker line', 'Worker')));
  });
  assert.equal('requestId' in record, false);
  assert.equal(record.message, 'worker line');
  assert.equal(record.context, 'Worker');
});
