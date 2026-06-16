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

export interface MailProvider {
  send(input: SendMailInput): Promise<SendMailResult>;
}
