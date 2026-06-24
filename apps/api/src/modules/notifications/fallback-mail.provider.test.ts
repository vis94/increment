import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FallbackMailProvider } from './fallback-mail.provider';
import type { MailEvent, MailProvider, SendMailInput, SendMailResult, WebhookHeaders } from './mail-provider';

// A scriptable MailProvider double: either succeeds with a tagged message id, or throws.
class StubMail implements MailProvider {
  sends = 0;
  webhookCalls = 0;
  constructor(
    private readonly id: string,
    private readonly mode: 'ok' | 'fail' = 'ok',
  ) {}
  async send(_input: SendMailInput): Promise<SendMailResult> {
    this.sends += 1;
    if (this.mode === 'fail') throw new Error(`${this.id} down`);
    return { providerMessageId: this.id };
  }
  verifyWebhook(_rawBody: Buffer | string, _headers: WebhookHeaders): MailEvent {
    this.webhookCalls += 1;
    return { type: 'delivered', email: `${this.id}@example.com` };
  }
}

const INPUT: SendMailInput = { to: 'b@example.com', subject: 's', html: '<p>', kind: 'ticket_delivery' };

test('send returns the primary result and never touches the secondary when the primary succeeds', async () => {
  const primary = new StubMail('primary');
  const secondary = new StubMail('secondary');
  const fallback = new FallbackMailProvider(primary, secondary);

  const res = await fallback.send(INPUT);
  assert.equal(res.providerMessageId, 'primary');
  assert.equal(primary.sends, 1);
  assert.equal(secondary.sends, 0);
});

test('send falls back to the secondary when the primary fails', async () => {
  const primary = new StubMail('primary', 'fail');
  const secondary = new StubMail('secondary');
  const fallback = new FallbackMailProvider(primary, secondary);

  const res = await fallback.send(INPUT);
  assert.equal(res.providerMessageId, 'secondary');
  assert.equal(primary.sends, 1);
  assert.equal(secondary.sends, 1);
});

test('send rethrows when BOTH providers fail (so the job retries / dead-letters)', async () => {
  const primary = new StubMail('primary', 'fail');
  const secondary = new StubMail('secondary', 'fail');
  const fallback = new FallbackMailProvider(primary, secondary);

  await assert.rejects(() => fallback.send(INPUT), /secondary down/);
  assert.equal(primary.sends, 1);
  assert.equal(secondary.sends, 1);
});

test('verifyWebhook delegates to the primary only (it owns the signing secret)', () => {
  const primary = new StubMail('primary');
  const secondary = new StubMail('secondary');
  const fallback = new FallbackMailProvider(primary, secondary);

  const event = fallback.verifyWebhook('{}', {});
  assert.equal(event.email, 'primary@example.com');
  assert.equal(primary.webhookCalls, 1);
  assert.equal(secondary.webhookCalls, 0);
});
