import type { MailEvent, MailEventType } from './mail-provider';

// Normalize a Resend webhook payload (already signature-verified by the provider, or trusted JSON
// in dev) into a provider-neutral MailEvent. Kept SDK-free so both the Resend and Console providers
// can share it. Resend event types: email.delivered / email.bounced / email.complained / etc.
interface ResendWebhookPayload {
  type?: string;
  data?: {
    email_id?: string;
    to?: string[] | string;
    bounce?: { type?: string; subType?: string; message?: string };
  };
}

export function normalizeResendEvent(payload: unknown): MailEvent {
  const p = (payload ?? {}) as ResendWebhookPayload;
  const data = p.data ?? {};
  const email = (Array.isArray(data.to) ? data.to[0] : data.to) ?? '';
  const bounce = data.bounce ?? {};

  let type: MailEventType = 'other';
  if (p.type === 'email.delivered') {
    type = 'delivered';
  } else if (p.type === 'email.complained') {
    type = 'complained';
  } else if (p.type === 'email.bounced') {
    // Only PERMANENT (hard) bounces suppress; a transient bounce is a temporary blip — don't
    // poison the address over it.
    type = bounce.type === 'Transient' ? 'other' : 'bounced';
  }

  return { type, email, providerMessageId: data.email_id, detail: bounce.subType ?? bounce.message };
}
