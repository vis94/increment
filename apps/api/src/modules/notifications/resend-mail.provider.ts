import { Resend } from 'resend';
import type { MailProvider, SendMailInput, SendMailResult } from './mail-provider';

// The ONLY file permitted to import the Resend SDK (import-linted, HR-2 boundary). Everything
// else goes through MailProvider. Selected in prod when RESEND_API_KEY is set. The sending
// identity comes from MAIL_FROM (e.g. "Increment Tickets <tickets@yourdomain.com>") — the domain
// must be verified in Resend (SPF/DKIM) for deliverability.
export class ResendMailProvider implements MailProvider {
  private readonly resend: Resend;
  private readonly from: string;

  constructor(apiKey = process.env.RESEND_API_KEY, from = process.env.MAIL_FROM) {
    if (!apiKey) throw new Error('RESEND_API_KEY is required for ResendMailProvider');
    if (!from) throw new Error('MAIL_FROM is required for ResendMailProvider');
    this.resend = new Resend(apiKey);
    this.from = from;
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
}
