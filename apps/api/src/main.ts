import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  // rawBody:true preserves the exact request bytes so the Stripe webhook signature can be
  // verified against them (HR-5) — the parsed JSON body is still available for other routes.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.enableShutdownHooks(); // graceful drain on SIGTERM (rolling deploys)

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  new Logger('Bootstrap').log(`API listening on :${port}`);
}

void bootstrap();
