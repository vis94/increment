import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ArgumentsHost, BadRequestException, HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from './errors';
import { requestContextMiddleware } from './request-context';

// Minimal ArgumentsHost stub that captures what the filter writes to the response. Optionally runs
// inside a request-context scope carrying `requestId`, so the correlation id (9.1) is in the envelope.
function run(exception: unknown, requestId?: string): { status: number; body: unknown } {
  const captured: { status: number; body: unknown } = { status: 0, body: undefined };
  const res = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => ({ method: 'POST', url: '/x' }),
    }),
  } as unknown as ArgumentsHost;
  const invoke = () => new AllExceptionsFilter().catch(exception, host);
  if (requestId) {
    const req = { headers: { 'x-request-id': requestId }, ip: null } as unknown as Request;
    requestContextMiddleware(req, { setHeader() {} } as never, invoke);
  } else {
    invoke();
  }
  return captured;
}

test('HttpException preserves its status and body, plus the correlation id', () => {
  const out = run(new BadRequestException('eventId is required'), 'req-http');
  assert.equal(out.status, HttpStatus.BAD_REQUEST);
  // Nest's BadRequestException response shape is preserved, with requestId added (9.1).
  assert.deepEqual(out.body, {
    statusCode: 400,
    message: 'eventId is required',
    error: 'Bad Request',
    requestId: 'req-http',
  });
});

test('DomainError subclasses map by code to the right status', () => {
  assert.equal(run(new NotFoundError('order')).status, 404);
  assert.equal(run(new ConflictError('already refunded')).status, 409);
  assert.equal(run(new ValidationError('bad')).status, 400);
  assert.equal(run(new ForbiddenError()).status, 403);
});

test('DomainError envelope carries code + message + correlation id, never a stack', () => {
  const out = run(new NotFoundError('order'), 'req-abc') as { status: number; body: Record<string, unknown> };
  assert.deepEqual(out.body, { statusCode: 404, error: 'NOT_FOUND', message: 'order not found', requestId: 'req-abc' });
  assert.equal('stack' in out.body, false);
});

test('an unknown DomainError code defaults to 400', () => {
  const out = run(new DomainError('weird', 'SOMETHING_ELSE'));
  assert.equal(out.status, 400);
});

test('unexpected errors become a generic 500 with no internals leaked', () => {
  const out = run(new Error('connection string postgres://user:secret@host'), 'req-500') as {
    status: number;
    body: Record<string, unknown>;
  };
  assert.equal(out.status, 500);
  assert.deepEqual(out.body, {
    statusCode: 500,
    error: 'Internal Server Error',
    message: 'Internal server error',
    requestId: 'req-500',
  });
  // The real message (which could contain secrets/PII) must not reach the client.
  assert.equal(JSON.stringify(out.body).includes('secret'), false);
});

// Non-Error throwables (e.g. `throw 'oops'`) must not crash the filter.
test('non-Error throwables still produce a 500 envelope', () => {
  const out = run('oops');
  assert.equal(out.status, 500);
});
