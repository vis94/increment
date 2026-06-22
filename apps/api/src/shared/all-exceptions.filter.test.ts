import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ArgumentsHost, BadRequestException, HttpStatus } from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from './errors';

// Minimal ArgumentsHost stub that captures what the filter writes to the response.
function run(exception: unknown): { status: number; body: unknown } {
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
  new AllExceptionsFilter().catch(exception, host);
  return captured;
}

test('HttpException passes its status and body through unchanged', () => {
  const out = run(new BadRequestException('eventId is required'));
  assert.equal(out.status, HttpStatus.BAD_REQUEST);
  // Nest's BadRequestException response shape is preserved verbatim.
  assert.deepEqual(out.body, {
    statusCode: 400,
    message: 'eventId is required',
    error: 'Bad Request',
  });
});

test('DomainError subclasses map by code to the right status', () => {
  assert.equal(run(new NotFoundError('order')).status, 404);
  assert.equal(run(new ConflictError('already refunded')).status, 409);
  assert.equal(run(new ValidationError('bad')).status, 400);
  assert.equal(run(new ForbiddenError()).status, 403);
});

test('DomainError envelope carries code + message, never a stack', () => {
  const out = run(new NotFoundError('order')) as { status: number; body: Record<string, unknown> };
  assert.deepEqual(out.body, { statusCode: 404, error: 'NOT_FOUND', message: 'order not found' });
  assert.equal('stack' in out.body, false);
});

test('an unknown DomainError code defaults to 400', () => {
  const out = run(new DomainError('weird', 'SOMETHING_ELSE'));
  assert.equal(out.status, 400);
});

test('unexpected errors become a generic 500 with no internals leaked', () => {
  const out = run(new Error('connection string postgres://user:secret@host')) as {
    status: number;
    body: Record<string, unknown>;
  };
  assert.equal(out.status, 500);
  assert.deepEqual(out.body, {
    statusCode: 500,
    error: 'Internal Server Error',
    message: 'Internal server error',
  });
  // The real message (which could contain secrets/PII) must not reach the client.
  assert.equal(JSON.stringify(out.body).includes('secret'), false);
});

// Non-Error throwables (e.g. `throw 'oops'`) must not crash the filter.
test('non-Error throwables still produce a 500 envelope', () => {
  const out = run('oops');
  assert.equal(out.status, 500);
});
