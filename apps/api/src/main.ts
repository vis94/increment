import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { localUploadsDir } from './shared/storage/local-storage.provider';

async function bootstrap() {
  // rawBody:true preserves the exact request bytes so the Stripe webhook signature can be
  // verified against them (HR-5) — the parsed JSON body is still available for other routes.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.enableShutdownHooks(); // graceful drain on SIGTERM (rolling deploys)

  // Serve locally-uploaded files (LocalStorageProvider, dev/tests) at /uploads. In prod the
  // GcsStorageProvider returns GCS URLs instead, so this just serves an empty dir — harmless.
  app.useStaticAssets(localUploadsDir(), { prefix: '/uploads' });

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  new Logger('Bootstrap').log(`API listening on :${port}`);
}

void bootstrap();
