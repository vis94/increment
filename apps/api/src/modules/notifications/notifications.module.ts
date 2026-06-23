import { Module } from '@nestjs/common';
import { MAIL_PROVIDER } from './mail-provider';
import { createMailProvider } from './create-mail-provider';
import { NotificationsController } from './notifications.controller';

// Notifications context. Provides the MAIL_PROVIDER seam — Resend in prod, the console logger
// in dev/tests — selected by createMailProvider(). The Resend SDK never escapes this module
// (import-linted). Sending runs in the worker (send-confirmation); the controller hosts the ESP
// delivery webhook (Resend → delivered/bounced/complained) that drives the suppression list.
@Module({
  controllers: [NotificationsController],
  providers: [{ provide: MAIL_PROVIDER, useFactory: createMailProvider }],
  exports: [MAIL_PROVIDER],
})
export class NotificationsModule {}
