import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { MailProvider, SendMailInput, SendMailResult } from './mail-provider';

// Dev/test mail provider (mirrors FakeSettlementProvider). Selected when RESEND_API_KEY is
// unset, so the whole notification path runs with no email account — it logs instead of sending
// and returns a deterministic-ish fake message id. Tests inject their own recording instance.
export class ConsoleMailProvider implements MailProvider {
  private readonly log = new Logger('ConsoleMailProvider');
  readonly sent: SendMailInput[] = []; // tests can assert against this

  async send(input: SendMailInput): Promise<SendMailResult> {
    this.sent.push(input);
    this.log.log(
      `[email:${input.kind}] to=${input.to} subject="${input.subject}" attachments=${input.attachments?.length ?? 0}`,
    );
    return { providerMessageId: `console_${randomUUID()}` };
  }
}
