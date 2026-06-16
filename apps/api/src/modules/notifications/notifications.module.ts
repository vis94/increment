import { Module } from '@nestjs/common';
import { MAIL_PROVIDER } from './mail-provider';
import { createMailProvider } from './create-mail-provider';

// Notifications context. Provides the MAIL_PROVIDER seam — Resend in prod, the console logger
// in dev/tests — selected by createMailProvider(). The Resend SDK never escapes this module
// (import-linted). Delivery itself runs in the worker (send-confirmation); this module exists
// so any future HTTP surface (e.g. resend-receipt) can inject the provider.
@Module({
  providers: [{ provide: MAIL_PROVIDER, useFactory: createMailProvider }],
  exports: [MAIL_PROVIDER],
})
export class NotificationsModule {}
