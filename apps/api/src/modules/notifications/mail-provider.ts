// The email seam (Notifications context). Everything outside this module enqueues mail through
// the notifications worker; the actual ESP (Resend in prod, a console logger in dev/tests) sits
// behind this interface and is selected in create-mail-provider.ts — mirroring SettlementModule's
// Stripe-vs-Fake choice. The Resend SDK never escapes this module (import-linted).

export const MAIL_PROVIDER = Symbol('MAIL_PROVIDER');

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface SendMailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
  attachments?: MailAttachment[];
  kind: string; // 'order_confirmation' | 'ticket_delivery' | … — for the notifications log
}

export interface SendMailResult {
  providerMessageId: string;
}

// Provider-neutral delivery event (from the ESP webhook). Keeps the Resend/Svix specifics behind
// the seam, exactly like SettlementProvider.verifyWebhook does for Stripe. 'bounced' here means a
// HARD bounce (permanent); soft/transient bounces map to 'other' so we don't suppress on a blip.
export type MailEventType = 'delivered' | 'bounced' | 'complained' | 'other';
export interface MailEvent {
  type: MailEventType;
  email: string; // the recipient the event is about (lower-cased by the handler)
  providerMessageId?: string; // correlates back to the notifications row
  detail?: string; // bounce sub-type / diagnostic
}

export type WebhookHeaders = Record<string, string | string[] | undefined>;

export interface MailProvider {
  send(input: SendMailInput): Promise<SendMailResult>;

  /**
   * Verify + normalize an ESP delivery webhook (Resend signs with Svix; the SDK stays in this
   * module, HR-2). Throws if the signature is invalid. Returns the normalized event.
   */
  verifyWebhook(rawBody: Buffer | string, headers: WebhookHeaders): MailEvent;
}
