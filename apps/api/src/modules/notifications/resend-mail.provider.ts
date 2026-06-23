import { Resend } from 'resend';
import { Webhook } from 'svix';
import type { MailEvent, MailProvider, SendMailInput, SendMailResult, WebhookHeaders } from './mail-provider';
import { normalizeResendEvent } from './mail-events';

const hdr = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''));

// The ONLY file permitted to import the Resend SDK (import-linted, HR-2 boundary). Everything
// else goes through MailProvider. Selected in prod when RESEND_API_KEY is set. The sending
// identity comes from MAIL_FROM (e.g. "Increment Tickets <tickets@yourdomain.com>") — the domain
// must be verified in Resend (SPF/DKIM) for deliverability.
export class ResendMailProvider implements MailProvider {
  private readonly resend: Resend;
  private readonly from: string;
  private readonly webhookSecret?: string;

  constructor(
    apiKey = process.env.RESEND_API_KEY,
    from = process.env.MAIL_FROM,
    webhookSecret = process.env.RESEND_WEBHOOK_SECRET,
  ) {
    if (!apiKey) throw new Error('RESEND_API_KEY is required for ResendMailProvider');
    if (!from) throw new Error('MAIL_FROM is required for ResendMailProvider');
    this.resend = new Resend(apiKey);
    this.from = from;
    this.webhookSecret = webhookSecret;
  }

  async send(input: SendMailInput): Promise<SendMailResult> {
    const { data, error } = await this.resend.emails.send({
      from: this.from,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
      attachments: input.attachments?.map((a) => ({ filename: a.filename, content: a.content })),
    });
    if (error) throw new Error(`Resend send failed: ${error.message}`);
    if (!data?.id) throw new Error('Resend returned no message id');
    return { providerMessageId: data.id };
  }

  // Resend signs delivery webhooks with Svix. Verify against the raw bytes (throws on a bad
  // signature) before trusting the payload, then normalize it. The Svix SDK stays in this module.
  verifyWebhook(rawBody: Buffer | string, headers: WebhookHeaders): MailEvent {
    if (!this.webhookSecret) throw new Error('RESEND_WEBHOOK_SECRET is not configured');
    const payload = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
    const verified = new Webhook(this.webhookSecret).verify(payload, {
      'svix-id': hdr(headers['svix-id']),
      'svix-timestamp': hdr(headers['svix-timestamp']),
      'svix-signature': hdr(headers['svix-signature']),
    });
    return normalizeResendEvent(verified);
  }
}
