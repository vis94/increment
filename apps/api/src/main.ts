import 'dotenv/config';
import './instrument'; // Sentry — must load before NestFactory/http so instrumentation can patch it
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureHardening } from './shared/http-hardening';
import { createAppLogger } from './shared/logger';
import { requestContextMiddleware } from './shared/request-context';
import { localUploadsDir } from './shared/storage/local-storage.provider';

async function bootstrap() {
  // rawBody:true preserves the exact request bytes so the Stripe webhook signature can be
  // verified against them (HR-5) — the parsed JSON body is still available for other routes.
  // bufferLogs holds early logs until our structured logger is wired, so even bootstrap logs are
  // emitted as correlation-aware JSON in prod (9.1).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, bufferLogs: true });
  app.useLogger(createAppLogger());
  app.enableShutdownHooks(); // graceful drain on SIGTERM (rolling deploys)

  // Phase 9.0 — security headers, CORS allowlist, trust-proxy, body-size limits (preserving the
  // webhook raw body). Global ValidationPipe + exception filter are wired in AppModule.
  configureHardening(app);

  // Per-request context (de-spoofed IP + user-agent) for the INV-9 audit log. After hardening so
  // `trust proxy` is applied when it reads req.ip.
  app.use(requestContextMiddleware);

  // Serve locally-uploaded files (LocalStorageProvider, dev/tests) at /uploads. In prod the
  // GcsStorageProvider returns GCS URLs instead, so this just serves an empty dir — harmless.
  app.useStaticAssets(localUploadsDir(), { prefix: '/uploads' });

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  new Logger('Bootstrap').log(`API listening on :${port}`);
}

void bootstrap();
