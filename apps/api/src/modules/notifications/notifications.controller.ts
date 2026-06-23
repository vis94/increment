import { BadRequestException, Controller, Headers, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import * as Sentry from '@sentry/node';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { MAIL_PROVIDER, type MailProvider, type WebhookHeaders } from './mail-provider';
import { handleMailEvent } from './handle-mail-event';

// Kinds whose bounce/complaint means a buyer likely never got their tickets — worth paging on.
const TICKET_BEARING = new Set(['order_confirmation', 'ticket_delivery']);

// ESP delivery webhook (Resend). PUBLIC, authenticated by the Svix signature (not a session) —
// same pattern as the Stripe webhook. Records delivery/bounce/complaint and maintains the
// suppression list so we stop emailing dead/complaining addresses (deliverability).
@Controller()
export class NotificationsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MAIL_PROVIDER) private readonly mail: MailProvider,
  ) {}

  @Post('webhooks/resend')
  @HttpCode(200)
  async resendWebhook(@Req() req: RawBodyRequest<Request>, @Headers() headers: WebhookHeaders) {
    const raw = req.rawBody;
    if (!raw) throw new BadRequestException('missing raw body');

    let event;
    try {
      event = this.mail.verifyWebhook(raw, headers);
    } catch (e) {
      throw new BadRequestException(`mail webhook verification failed: ${(e as Error).message}`);
    }

    const { suppressed, notificationKind } = await handleMailEvent(this.db, event);

    // A ticket-bearing email that bounced/complained means the buyer probably has no ticket — alert
    // so support can reach out (they can still self-serve at /account/tickets).
    if (suppressed && notificationKind && TICKET_BEARING.has(notificationKind)) {
      Sentry.captureMessage(
        `Ticket email ${event.type} for ${event.email} (kind=${notificationKind}) — buyer may not have received their tickets`,
        'error',
      );
    }
    return { ok: true };
  }
}
