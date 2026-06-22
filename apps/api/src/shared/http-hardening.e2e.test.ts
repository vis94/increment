import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Controller, HttpCode, Post, Req, type RawBodyRequest } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import type { Request } from 'express';
import request from 'supertest';
import { configureHardening } from './http-hardening';

// Env must be set before configureHardening reads it (below, in `before`).
process.env.BODY_LIMIT = '1kb';
process.env.CORS_ORIGINS = 'https://app.example.com';

// A tiny controller (no DI — so it runs under tsx, where decorator metadata for injection is
// dropped) that echoes back the raw request bytes and the resolved client IP.
@Controller()
class EchoController {
  @Post('echo-raw')
  @HttpCode(200)
  echo(@Req() req: RawBodyRequest<Request>) {
    return { raw: req.rawBody?.toString('utf8') ?? null, ip: req.ip };
  }
}

let app: NestExpressApplication;

before(async () => {
  const moduleRef = await Test.createTestingModule({ controllers: [EchoController] }).compile();
  // `rawBody: true` is exactly how main.ts boots — the path the Stripe webhook depends on (HR-5).
  app = moduleRef.createNestApplication<NestExpressApplication>(new ExpressAdapter(), { rawBody: true });
  configureHardening(app);
  await app.init();
});

after(async () => {
  await app?.close();
});

test('raw body is preserved verbatim after the body-size limit is applied (HR-5)', async () => {
  // The exact bytes matter: Stripe's signature is checked against them.
  const payload = JSON.stringify({ id: 'evt_123', type: 'payment_intent.succeeded' });
  const res = await request(app.getHttpServer())
    .post('/echo-raw')
    .set('Content-Type', 'application/json')
    .send(payload);

  assert.equal(res.status, 200);
  assert.equal(res.body.raw, payload, 'rawBody must equal the exact bytes sent');
});

test('helmet security headers are present', async () => {
  const res = await request(app.getHttpServer()).post('/echo-raw').send('{}');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  // helmet hides the framework fingerprint.
  assert.equal(res.headers['x-powered-by'], undefined);
});

test('CORS reflects only an allowlisted origin', async () => {
  const allowed = await request(app.getHttpServer())
    .post('/echo-raw')
    .set('Origin', 'https://app.example.com')
    .send('{}');
  assert.equal(allowed.headers['access-control-allow-origin'], 'https://app.example.com');

  const denied = await request(app.getHttpServer())
    .post('/echo-raw')
    .set('Origin', 'https://evil.example.com')
    .send('{}');
  assert.notEqual(denied.headers['access-control-allow-origin'], 'https://evil.example.com');
});

test('oversized bodies are rejected with 413', async () => {
  const huge = JSON.stringify({ blob: 'x'.repeat(2000) }); // > 1kb limit
  const res = await request(app.getHttpServer())
    .post('/echo-raw')
    .set('Content-Type', 'application/json')
    .send(huge);
  assert.equal(res.status, 413);
});
