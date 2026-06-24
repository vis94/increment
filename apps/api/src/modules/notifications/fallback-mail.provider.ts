import * as Sentry from '@sentry/node';
import { Logger } from '@nestjs/common';
import type { MailEvent, MailProvider, SendMailInput, SendMailResult, WebhookHeaders } from './mail-provider';

// Ticket-delivery resilience (9.6). The ticket IS the email, so a primary-ESP send failure must not
// silently strand a buyer. This composes a primary + secondary MailProvider behind the SAME seam:
// send() tries the primary and, on failure, falls back to the secondary — alerting Sentry so the
// primary outage is visible even though the buyer still gets their tickets. If BOTH fail it rethrows,
// so the caller (the worker's send-confirmation handler) retries and ultimately dead-letters (never
// loses the job). verifyWebhook stays on the PRIMARY: delivery webhooks come from whichever ESP owns
// the configured signing secret (Resend/Svix today), so there's no second signature to verify.
//
// Composed in create-mail-provider.ts only when a secondary provider is configured; with no secondary
// the factory returns the primary alone, so this wrapper is inert until a concrete second transport
// (e.g. SMTP) is added — see the TODO there.
export class FallbackMailProvider implements MailProvider {
  private readonly log = new Logger('FallbackMailProvider');

  constructor(
    private readonly primary: MailProvider,
    private readonly secondary: MailProvider,
  ) {}

  async send(input: SendMailInput): Promise<SendMailResult> {
    try {
      return await this.primary.send(input);
    } catch (primaryErr) {
      this.log.error(
        `Primary mail send failed (kind=${input.kind}) — falling back to secondary provider`,
        primaryErr as Error,
      );
      Sentry.captureException(primaryErr, { tags: { mail_fallback: 'engaged', mail_kind: input.kind } });
      try {
        return await this.secondary.send(input);
      } catch (secondaryErr) {
        // Both providers are down — surface loudly and rethrow so the job retries/dead-letters.
        this.log.error(`Secondary mail send ALSO failed (kind=${input.kind})`, secondaryErr as Error);
        Sentry.captureException(secondaryErr, { tags: { mail_fallback: 'failed', mail_kind: input.kind } });
        throw secondaryErr;
      }
    }
  }

  verifyWebhook(rawBody: Buffer | string, headers: WebhookHeaders): MailEvent {
    return this.primary.verifyWebhook(rawBody, headers);
  }
}
